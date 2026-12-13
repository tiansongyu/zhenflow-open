#pragma once

#include <curl/curl.h>
#include <mpv/stream_cb.h>
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <strings.h>
#include <thread>
#include <vector>

namespace zf {

// The immutable request is copied by mpv's demux thread. A replacement plan
// cannot change the URL or credentials of a stream that is still closing.
struct RangeRequest {
    std::string uri, url;
    std::map<std::string, std::string> headers;
};

// Async double-buffered HTTP Range stream for Quark MP4 fallback:
// - 2 MiB bounded range chunks (halves HTTP round-trips vs 1 MiB while staying ~4 MiB total RAM)
// - Dedicated background prefetch worker reusing a persistent keep-alive CURL handle
// - Automatic retry with fresh-connect & interruptible backoff on transient Wi-Fi / CDN errors
class QuarkRangeStream {
public:
    static constexpr size_t blockSize = 2 * 1024 * 1024;
    static constexpr int maxRetries = 3;

private:
    struct Block {
        int64_t start = 0;
        std::vector<char> data;
        bool valid = false;

        bool contains(int64_t pos) const {
            return valid && pos >= start &&
                   static_cast<uint64_t>(pos - start) < data.size();
        }
        int64_t endOffset() const {
            return start + static_cast<int64_t>(data.size());
        }
    };

    struct FetchContext {
        QuarkRangeStream* self = nullptr;
        uint64_t gen = 0;
        std::vector<char>* out = nullptr;
        long long first = -1;
        long long last = -1;
        long long total = -1;
    };

    CURL* curl_ = nullptr;
    curl_slist* headers_ = nullptr;
    std::shared_ptr<const RangeRequest> request_;

    std::atomic<bool> canceled_{false};
    std::atomic<uint64_t> activeGen_{0};
    uint64_t startAbortEpoch_ = 0;

    static std::atomic<uint64_t>& globalAbortEpoch() {
        static std::atomic<uint64_t> epoch{0};
        return epoch;
    }

    bool globallyAborted() const {
        return globalAbortEpoch().load(std::memory_order_acquire) != startAbortEpoch_;
    }

    // Active block owned exclusively by mpv's demux thread (read/seek/size).
    Block current_;
    int64_t position_ = 0;

    // Shared state between mpv demux thread and background prefetch worker.
    std::mutex mutex_;
    std::condition_variable cv_;
    Block prefetched_;
    int64_t knownSize_ = -1;
    int64_t prefetchTarget_ = -1;
    uint64_t prefetchGen_ = 0;
    bool prefetchBusy_ = false;
    bool prefetchFailed_ = false;
    bool closing_ = false;
    std::thread worker_;

    static size_t receive(char* data, size_t size, size_t count, void* ctx) {
        auto* fc = static_cast<FetchContext*>(ctx);
        const size_t n = size * count;
        if (fc->self->shouldAbort(fc->gen) || n > blockSize - fc->out->size()) return 0;
        fc->out->insert(fc->out->end(), data, data + n);
        return n;
    }

    static size_t header(char* data, size_t size, size_t count, void* ctx) {
        const size_t n = size * count;
        if (n > 14 && !strncasecmp(data, "Content-Range:", 14)) {
            auto* fc = static_cast<FetchContext*>(ctx);
            std::string value(data + 14, n - 14);
            std::sscanf(value.c_str(), " bytes %lld-%lld/%lld", &fc->first, &fc->last, &fc->total);
        }
        return n;
    }

    static int progress(void* ctx, curl_off_t, curl_off_t, curl_off_t, curl_off_t) {
        auto* fc = static_cast<FetchContext*>(ctx);
        return fc->self->shouldAbort(fc->gen) ? 1 : 0;
    }

    bool shouldAbort(uint64_t gen) const {
        return canceled_.load(std::memory_order_acquire) ||
               globallyAborted() ||
               activeGen_.load(std::memory_order_acquire) != gen;
    }

    static bool isRetryableCurlCode(CURLcode code) {
        switch (code) {
            case CURLE_OPERATION_TIMEDOUT:
            case CURLE_RECV_ERROR:
            case CURLE_SEND_ERROR:
            case CURLE_GOT_NOTHING:
            case CURLE_COULDNT_CONNECT:
            case CURLE_COULDNT_RESOLVE_HOST:
            case CURLE_PARTIAL_FILE:
            case CURLE_SSL_CONNECT_ERROR:
#ifdef CURLE_HTTP2
            case CURLE_HTTP2:
#endif
#ifdef CURLE_HTTP2_STREAM
            case CURLE_HTTP2_STREAM:
#endif
                return true;
            default:
                return false;
        }
    }

    static bool isRetryableHttpStatus(long status) {
        return status == 0 || status == 408 || status == 429 ||
               status == 500 || status == 502 || status == 503 || status == 504;
    }

    bool fetchBlockWithRetry(int64_t offset, uint64_t gen, int64_t knownSize,
                             std::vector<char>& outData, int64_t& outTotal) {
        if (!curl_ || offset < 0 || offset > INT64_MAX - static_cast<int64_t>(blockSize)) {
            return false;
        }
        if (knownSize >= 0 && offset >= knownSize) {
            outData.clear();
            outTotal = knownSize;
            return true;
        }

        const int64_t end = std::min(offset + static_cast<int64_t>(blockSize) - 1,
                                     knownSize > 0 ? knownSize - 1 : INT64_MAX);
        const std::string range = std::to_string(offset) + "-" + std::to_string(end);

        for (int attempt = 0; attempt < maxRetries; ++attempt) {
            if (shouldAbort(gen)) return false;

            outData.clear();
            if (outData.capacity() < blockSize) outData.reserve(blockSize);

            FetchContext fc{this, gen, &outData, -1, -1, -1};
            curl_easy_setopt(curl_, CURLOPT_RANGE, range.c_str());
            curl_easy_setopt(curl_, CURLOPT_FRESH_CONNECT, attempt > 0 ? 1L : 0L);
            curl_easy_setopt(curl_, CURLOPT_WRITEDATA, &fc);
            curl_easy_setopt(curl_, CURLOPT_HEADERDATA, &fc);
            curl_easy_setopt(curl_, CURLOPT_XFERINFODATA, &fc);

            const CURLcode rc = curl_easy_perform(curl_);
            if (shouldAbort(gen)) return false;

            long status = 0;
            curl_easy_getinfo(curl_, CURLINFO_RESPONSE_CODE, &status);

            if (rc == CURLE_OK && status == 206 &&
                fc.first == offset && fc.last >= fc.first && fc.last <= end &&
                fc.total > fc.last &&
                (knownSize < 0 || fc.total == knownSize) &&
                static_cast<uint64_t>(fc.last - fc.first + 1) == outData.size()) {
                outTotal = fc.total;
                return true;
            }

            const bool retryable = (rc != CURLE_OK) ? isRetryableCurlCode(rc) : isRetryableHttpStatus(status);
            if (!retryable || attempt + 1 >= maxRetries) {
                return false;
            }

            const auto backoff = std::chrono::milliseconds(attempt == 0 ? 150 : 400);
            std::unique_lock<std::mutex> lk(mutex_);
            cv_.wait_for(lk, backoff, [this, gen]() {
                return closing_ || shouldAbort(gen);
            });
            if (closing_ || shouldAbort(gen)) return false;
        }
        return false;
    }

    void workerLoop() {
        std::vector<char> scratch;
        scratch.reserve(blockSize);

        for (;;) {
            int64_t target = -1;
            uint64_t gen = 0;
            int64_t known = -1;

            {
                std::unique_lock<std::mutex> lk(mutex_);
                cv_.wait_for(lk, std::chrono::milliseconds(100), [this]() {
                    return closing_ || canceled_.load(std::memory_order_acquire) || globallyAborted() ||
                           (prefetchTarget_ >= 0 && !prefetched_.valid && !prefetchFailed_);
                });
                if (closing_ || canceled_.load(std::memory_order_acquire) || globallyAborted()) {
                    cv_.notify_all();
                    break;
                }
                if (!(prefetchTarget_ >= 0 && !prefetched_.valid && !prefetchFailed_)) {
                    continue;
                }

                target = prefetchTarget_;
                gen = prefetchGen_;
                known = knownSize_;
                prefetchBusy_ = true;
            }

            int64_t fetchedTotal = -1;
            const bool ok = fetchBlockWithRetry(target, gen, known, scratch, fetchedTotal);

            {
                std::lock_guard<std::mutex> lk(mutex_);
                prefetchBusy_ = false;
                if (gen == prefetchGen_ && target == prefetchTarget_) {
                    if (ok) {
                        prefetched_.start = target;
                        prefetched_.data.swap(scratch);
                        prefetched_.valid = true;
                        prefetchFailed_ = false;
                        if (fetchedTotal >= 0) knownSize_ = fetchedTotal;
                    } else {
                        prefetched_.valid = false;
                        prefetched_.data.clear();
                        prefetchFailed_ = true;
                    }
                }
            }
            cv_.notify_all();
        }
    }

    void schedulePrefetchLocked(int64_t nextOffset, bool abortInFlight) {
        if (closing_ || canceled_.load(std::memory_order_acquire)) return;
        if (nextOffset < 0 || (knownSize_ >= 0 && nextOffset >= knownSize_)) {
            prefetchTarget_ = -1;
            prefetchFailed_ = false;
            return;
        }
        if (prefetched_.contains(nextOffset)) return;
        if (!abortInFlight && prefetchTarget_ == nextOffset && (prefetchBusy_ || !prefetchFailed_)) return;

        ++prefetchGen_;
        activeGen_.store(prefetchGen_, std::memory_order_release);
        prefetched_.valid = false;
        prefetched_.data.clear();
        prefetchTarget_ = nextOffset;
        prefetchFailed_ = false;
        cv_.notify_all();
    }

    bool ensureCurrentCoversPosition() {
        if (current_.contains(position_)) return true;

        std::unique_lock<std::mutex> lk(mutex_);
        for (;;) {
            if (closing_ || canceled_.load(std::memory_order_acquire) || globallyAborted()) return false;
            if (knownSize_ >= 0 && position_ >= knownSize_) return false;

            // Fast path: background double-buffer already prefetched this range!
            if (prefetched_.contains(position_)) {
                current_.start = prefetched_.start;
                current_.data.swap(prefetched_.data);
                current_.valid = true;
                prefetched_.valid = false;
                prefetched_.data.clear();
                prefetchTarget_ = -1;
                prefetchFailed_ = false;
                schedulePrefetchLocked(current_.endOffset(), false);
                return true;
            }

            // If the previous request for this exact position failed and worker is idle, surface error.
            if (prefetchFailed_ && !prefetchBusy_ && prefetchTarget_ == position_) {
                prefetchFailed_ = false;
                prefetchTarget_ = -1;
                return false;
            }

            // Ensure worker is fetching the block starting at position_.
            if (prefetchTarget_ != position_) {
                schedulePrefetchLocked(position_, true);
            }

            cv_.wait_for(lk, std::chrono::milliseconds(100), [this]() {
                return closing_ || canceled_.load(std::memory_order_acquire) || globallyAborted() ||
                       prefetched_.contains(position_) ||
                       (prefetchFailed_ && !prefetchBusy_ && prefetchTarget_ == position_);
            });
        }
    }

    int64_t read(char* dst, uint64_t wanted) {
        if (canceled_.load(std::memory_order_acquire)) return MPV_ERROR_LOADING_FAILED;
        if (!wanted) return 0;

        {
            std::lock_guard<std::mutex> lk(mutex_);
            if (knownSize_ >= 0 && position_ >= knownSize_) return 0;
        }

        if (!current_.contains(position_)) {
            if (!ensureCurrentCoversPosition()) {
                std::lock_guard<std::mutex> lk(mutex_);
                if (!canceled_.load(std::memory_order_acquire) && knownSize_ >= 0 && position_ >= knownSize_) {
                    return 0;
                }
                current_.valid = false;
                current_.data.clear();
                return MPV_ERROR_LOADING_FAILED;
            }
        }

        const size_t offset = static_cast<size_t>(position_ - current_.start);
        const size_t n = static_cast<size_t>(std::min<uint64_t>(wanted, current_.data.size() - offset));
        std::memcpy(dst, current_.data.data() + offset, n);
        position_ += static_cast<int64_t>(n);
        return static_cast<int64_t>(n);
    }

    int64_t seek(int64_t offset) {
        if (offset < 0) return MPV_ERROR_UNSUPPORTED;
        std::lock_guard<std::mutex> lk(mutex_);
        if (knownSize_ >= 0 && offset > knownSize_) return MPV_ERROR_UNSUPPORTED;
        position_ = offset;
        if (!current_.contains(offset) && !prefetched_.contains(offset) &&
            (knownSize_ < 0 || offset < knownSize_)) {
            schedulePrefetchLocked(offset, true);
        }
        return position_;
    }

    int64_t size() {
        {
            std::lock_guard<std::mutex> lk(mutex_);
            if (knownSize_ >= 0) return knownSize_;
        }
        if (!ensureCurrentCoversPosition()) return MPV_ERROR_UNSUPPORTED;
        std::lock_guard<std::mutex> lk(mutex_);
        return knownSize_ >= 0 ? knownSize_ : MPV_ERROR_UNSUPPORTED;
    }

    void cancel() {
        {
            std::lock_guard<std::mutex> lk(mutex_);
            canceled_.store(true, std::memory_order_release);
        }
        cv_.notify_all();
    }

    bool initCurlAndStart() {
        curl_ = curl_easy_init();
        if (!curl_) return false;
        for (const auto& kv : request_->headers) {
            auto* list = curl_slist_append(headers_, (kv.first + ": " + kv.second).c_str());
            if (!list) return false;
            headers_ = list;
        }
        curl_easy_setopt(curl_, CURLOPT_URL, request_->url.c_str());
        curl_easy_setopt(curl_, CURLOPT_HTTPHEADER, headers_);
#ifdef __SWITCH__
        curl_easy_setopt(curl_, CURLOPT_CAINFO, "romfs:/ca-certificates.crt");
#endif
        curl_easy_setopt(curl_, CURLOPT_FOLLOWLOCATION, 1L);
        curl_easy_setopt(curl_, CURLOPT_MAXREDIRS, 5L);
        curl_easy_setopt(curl_, CURLOPT_TCP_KEEPALIVE, 1L);
        curl_easy_setopt(curl_, CURLOPT_CONNECTTIMEOUT, 6L);
        curl_easy_setopt(curl_, CURLOPT_TIMEOUT, 25L);
        curl_easy_setopt(curl_, CURLOPT_LOW_SPEED_LIMIT, 8192L);
        curl_easy_setopt(curl_, CURLOPT_LOW_SPEED_TIME, 8L);
        curl_easy_setopt(curl_, CURLOPT_NOSIGNAL, 1L);
        curl_easy_setopt(curl_, CURLOPT_WRITEFUNCTION, receive);
        curl_easy_setopt(curl_, CURLOPT_HEADERFUNCTION, header);
        curl_easy_setopt(curl_, CURLOPT_NOPROGRESS, 0L);
        curl_easy_setopt(curl_, CURLOPT_XFERINFOFUNCTION, progress);

        worker_ = std::thread(&QuarkRangeStream::workerLoop, this);
        return true;
    }

public:
    static void abortActiveStreams() {
        globalAbortEpoch().fetch_add(1, std::memory_order_acq_rel);
    }

    explicit QuarkRangeStream(std::shared_ptr<const RangeRequest> req)
        : request_(std::move(req)),
          startAbortEpoch_(globalAbortEpoch().load(std::memory_order_acquire)) {}

    ~QuarkRangeStream() {
        {
            std::lock_guard<std::mutex> lk(mutex_);
            closing_ = true;
            canceled_.store(true, std::memory_order_release);
        }
        cv_.notify_all();
        if (worker_.joinable()) worker_.join();
        if (curl_) curl_easy_cleanup(curl_);
        curl_slist_free_all(headers_);
    }

    static int open(void* context, char* uri, mpv_stream_cb_info* info) {
        auto req = std::atomic_load(static_cast<std::shared_ptr<const RangeRequest>*>(context));
        if (!req || req->uri != uri) return MPV_ERROR_LOADING_FAILED;
        auto stream = std::make_unique<QuarkRangeStream>(std::move(req));
        if (!stream->initCurlAndStart()) return MPV_ERROR_LOADING_FAILED;

        info->read_fn = [](void* p, char* dst, uint64_t bytes) {
            return static_cast<QuarkRangeStream*>(p)->read(dst, bytes);
        };
        info->seek_fn = [](void* p, int64_t offset) -> int64_t {
            return static_cast<QuarkRangeStream*>(p)->seek(offset);
        };
        info->size_fn = [](void* p) -> int64_t {
            return static_cast<QuarkRangeStream*>(p)->size();
        };
        info->cancel_fn = [](void* p) {
            static_cast<QuarkRangeStream*>(p)->cancel();
        };
        info->close_fn = [](void* p) {
            delete static_cast<QuarkRangeStream*>(p);
        };
        info->cookie = stream.release();
        return 0;
    }
};
} // namespace zf
