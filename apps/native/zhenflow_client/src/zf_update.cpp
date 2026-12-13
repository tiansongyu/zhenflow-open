#ifdef __SWITCH__
#include "zf_update.hpp"

#include <borealis.hpp>
#include <curl/curl.h>
#include <mbedtls/pk.h>
#include <mbedtls/sha256.h>
#include <nlohmann/json.hpp>
#include <pthread.h>
#include <switch.h>

#include <algorithm>
#include <array>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <dirent.h>
#include <mutex>
#include <new>
#include <optional>
#include <string>
#include <sys/stat.h>
#include <unistd.h>
#include <vector>

namespace {
using std::string;
using SteadyClock = std::chrono::steady_clock;

constexpr size_t kMaxNro = 128 * 1024 * 1024;
constexpr size_t kOtaThreadStackSize = 512 * 1024;  // Explicit 512KB stack for curl + JSON + RSA-3072 on Switch
// Supply your own RSA public key at build time via -DZF_OTA_PUBLIC_KEY_PEM="..."
// if you host signed self-hosted Switch OTA packages. Empty by default in OSS builds.
#ifdef ZF_OTA_PUBLIC_KEY_PEM
constexpr char kPublicKey[] = ZF_OTA_PUBLIC_KEY_PEM;
#else
constexpr char kPublicKey[] = "";
#endif

const char* const kForwarderCandidates[] = {
    "sdmc:/switch/ZhenFlow/ZhenFlow.nro",
    "sdmc:/switch/ZhenFlow.nro",
    "sdmc:/switch/zhenflow/ZhenFlow.nro",
    "sdmc:/switch/zhenflow/zhenflow.nro",
    "sdmc:/switch/zhenflow.nro",
};

std::mutex g_stateMutex;
std::mutex g_threadMutex;
pthread_t g_workerTid{};
bool g_workerValid = false;

std::atomic<bool> g_inFlight{false};
std::atomic<bool> g_cancelled{false};
std::atomic<bool> g_shuttingDown{false};

zf::OtaListener g_listener;
string g_argv0;
string g_targetPath = zf::ota::kDefaultInstallPath;
zf::OtaSnapshot g_snapshot{
    zf::OtaState::Idle,
    ZF_APP_VERSION,
    "",
    zf::ota::kDefaultInstallPath,
    "正在准备检查更新...",
    0,
    0,
    0,
    0.0,
    false,
};

struct Release {
    string version, hash, manifest;
    size_t size = 0;
};

inline bool shouldStopWork() {
    return g_shuttingDown.load(std::memory_order_acquire) ||
           g_cancelled.load(std::memory_order_acquire);
}

void setSnapshot(zf::OtaState state,
                 const string& latestVersion,
                 const string& message,
                 int progressPercent = 0,
                 size_t receivedBytes = 0,
                 size_t totalBytes = 0,
                 double speedBytesPerSec = 0.0) {
    zf::OtaSnapshot snapCopy;
    zf::OtaListener listenerCopy;
    {
        std::lock_guard<std::mutex> lk(g_stateMutex);
        g_snapshot.state = state;
        g_snapshot.currentVersion = ZF_APP_VERSION;
        if (!latestVersion.empty()) g_snapshot.latestVersion = latestVersion;
        g_snapshot.targetPath = g_targetPath;
        g_snapshot.message = message;
        g_snapshot.progressPercent = std::clamp(progressPercent, 0, 100);
        g_snapshot.receivedBytes = receivedBytes;
        g_snapshot.totalBytes = totalBytes;
        g_snapshot.speedBytesPerSec = speedBytesPerSec;
        g_snapshot.canHotReload = envHasNextLoad();
        snapCopy = g_snapshot;
        listenerCopy = g_listener;
    }
    if (listenerCopy && !g_shuttingDown.load(std::memory_order_acquire)) {
        brls::sync([cb = std::move(listenerCopy), snap = std::move(snapCopy)]() {
            cb(snap);
        });
    }
}

void ensureParentDirs(const string& filePath) {
    string dir = zf::ota::parentDirectory(filePath);
    if (dir.empty()) return;
    size_t start = dir.find(":/");
    size_t pos = (start == string::npos) ? 1 : start + 2;
    while (pos < dir.size()) {
        size_t slash = dir.find('/', pos);
        string sub = (slash == string::npos) ? dir : dir.substr(0, slash);
        if (!sub.empty()) mkdir(sub.c_str(), 0777);
        if (slash == string::npos) break;
        pos = slash + 1;
    }
}

void cleanupLegacyTempFiles(const string& destPath) {
    if (destPath.empty()) return;
    remove((destPath + ".part").c_str());
    remove((destPath + ".bak").c_str());
}

string hex(const unsigned char* data, size_t len) {
    static constexpr char digits[] = "0123456789abcdef";
    string result;
    result.reserve(len * 2);
    for (size_t i = 0; i < len; i++) {
        result += digits[data[i] >> 4];
        result += digits[data[i] & 15];
    }
    return result;
}

bool computeBufferSha256(const unsigned char* data, size_t len, string& outHex) {
    if (!data || len == 0) return false;
    unsigned char digest[32]{};
    if (mbedtls_sha256_ret(data, len, digest, 0) != 0) return false;
    outHex = hex(digest, sizeof(digest));
    return true;
}

bool computeFileSha256(const string& path, string& outHex, size_t& outSize, bool requireNroMagic) {
    FILE* file = fopen(path.c_str(), "rb");
    if (!file) return false;
    std::vector<unsigned char> buf(256 * 1024);
    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    bool ok = mbedtls_sha256_starts_ret(&ctx, 0) == 0;
    size_t total = 0;
    while (ok && !shouldStopWork()) {
        size_t n = fread(buf.data(), 1, buf.size(), file);
        if (!n) break;
        if (requireNroMagic && total == 0 && (n < 20 || memcmp(buf.data() + 16, "NRO0", 4) != 0)) {
            ok = false;
        }
        total += n;
        ok = ok && mbedtls_sha256_update_ret(&ctx, buf.data(), n) == 0;
    }
    unsigned char digest[32]{};
    ok = ok && !shouldStopWork() && !ferror(file) && total >= 0x80 &&
         mbedtls_sha256_finish_ret(&ctx, digest) == 0;
    mbedtls_sha256_free(&ctx);
    fclose(file);
    if (!ok) return false;
    outHex = hex(digest, sizeof(digest));
    outSize = total;
    return true;
}

std::optional<Release> parseRelease(const string& body) {
    try {
        auto json = nlohmann::json::parse(body);
        Release r{json.at("version").get<string>(), json.at("sha256").get<string>(), body,
                  json.at("size").get<size_t>()};
        string sig = json.at("signature").get<string>();
        if (zf::ota::versionNumber(r.version) < 0 || r.hash.size() != 64 ||
            r.hash.find_first_not_of("0123456789abcdef") != string::npos || r.size < 0x80 ||
            r.size > kMaxNro || sig.size() != 768 ||
            sig.find_first_not_of("0123456789abcdef") != string::npos) {
            return {};
        }
        string message = "ZhenFlow-NRO\n" + r.version + "\n" + std::to_string(r.size) + "\n" + r.hash + "\n";
        unsigned char digest[32];
        if (mbedtls_sha256_ret(reinterpret_cast<const unsigned char*>(message.data()), message.size(),
                               digest, 0)) {
            return {};
        }
        std::array<unsigned char, 384> signature{};
        for (size_t i = 0; i < signature.size(); i++) {
            signature[i] = static_cast<unsigned char>(std::stoul(sig.substr(i * 2, 2), nullptr, 16));
        }
        mbedtls_pk_context key;
        mbedtls_pk_init(&key);
        bool ok = mbedtls_pk_parse_public_key(&key, reinterpret_cast<const unsigned char*>(kPublicKey),
                                              sizeof(kPublicKey)) == 0 &&
                  mbedtls_pk_verify(&key, MBEDTLS_MD_SHA256, digest, sizeof(digest), signature.data(),
                                    signature.size()) == 0;
        mbedtls_pk_free(&key);
        if (ok) return r;
    } catch (const std::exception&) {
    }
    return {};
}

bool validNroOnDisk(const Release& r, const string& path) {
    struct stat st {};
    if (stat(path.c_str(), &st) != 0 || static_cast<size_t>(st.st_size) != r.size) return false;
    string digest;
    size_t size = 0;
    if (!computeFileSha256(path, digest, size, true)) return false;
    return size == r.size && digest == r.hash;
}

bool validNroBuffer(const Release& r, const std::vector<unsigned char>& bytes) {
    if (!zf::ota::validateNroBufferHeader(bytes.data(), bytes.size(), r.size)) {
        return false;
    }
    string digest;
    if (!computeBufferSha256(bytes.data(), bytes.size(), digest)) return false;
    return digest == r.hash;
}

// Writes a fully verified in-memory NRO directly onto destPath in one pass (zero .part files).
// Unmounts Switch romfs first so Horizon OS releases its read handle on the running .nro.
bool writeVerifiedNroDirectly(const std::vector<unsigned char>& bytes,
                              const Release& r,
                              const string& destPath,
                              string& outError) {
    ensureParentDirs(destPath);
    cleanupLegacyTempFiles(destPath);

    // Crucial on Switch Horizon OS: romfsInit() holds an open FsFile handle on argv[0] (.nro).
    // Without calling romfsExit() first, overwriting or renaming the running .nro fails with EACCES/EBUSY.
    romfsExit();

    FILE* out = fopen(destPath.c_str(), "wb");
    if (!out) {
        int firstErr = errno;
        brls::Logger::warning("OTA: direct fopen wb failed errno={}, trying remove+recreate", firstErr);
        remove(destPath.c_str());
        out = fopen(destPath.c_str(), "wb");
    }
    if (!out) {
        int err = errno;
        brls::Logger::error("OTA: unable to open {} for write (errno={})", destPath, err);
        romfsInit();
        outError = "无法写入 SD 卡文件（错误码 " + std::to_string(err) + "），请重试";
        return false;
    }

    std::vector<char> ioBuf(256 * 1024);
    setvbuf(out, ioBuf.data(), _IOFBF, ioBuf.size());

    constexpr size_t kWriteChunk = 512 * 1024;
    size_t written = 0;
    bool writeOk = true;
    while (written < bytes.size()) {
        const size_t chunk = std::min(kWriteChunk, bytes.size() - written);
        if (fwrite(bytes.data() + written, 1, chunk, out) != chunk) {
            writeOk = false;
            break;
        }
        written += chunk;
    }

    const int flushRc = fflush(out);
    const int syncRc = (flushRc == 0) ? fsync(fileno(out)) : -1;
    const int closeRc = fclose(out);
    (void)syncRc;

    if (!writeOk || flushRc != 0 || closeRc != 0) {
        int err = errno;
        brls::Logger::error("OTA: write/flush/close failed on {} (errno={})", destPath, err);
        romfsInit();
        outError = "写入 SD 卡未完成（请检查 SD 卡剩余空间）";
        return false;
    }

    if (!validNroOnDisk(r, destPath)) {
        brls::Logger::error("OTA: post-write verification failed on {}", destPath);
        romfsInit();
        outError = "写入后文件校验未通过，请重试更新";
        return false;
    }

    cleanupLegacyTempFiles(destPath);
    return true;
}

bool readFileIntoBuffer(const string& srcPath, std::vector<unsigned char>& outBytes) {
    struct stat st {};
    if (stat(srcPath.c_str(), &st) != 0 || st.st_size < 0x80 || static_cast<size_t>(st.st_size) > kMaxNro) {
        return false;
    }
    FILE* in = fopen(srcPath.c_str(), "rb");
    if (!in) return false;
    try {
        outBytes.resize(static_cast<size_t>(st.st_size));
    } catch (const std::bad_alloc&) {
        fclose(in);
        return false;
    }
    size_t offset = 0;
    while (offset < outBytes.size() && !shouldStopWork()) {
        size_t n = fread(outBytes.data() + offset, 1, outBytes.size() - offset, in);
        if (n == 0) break;
        offset += n;
    }
    const bool ok = !shouldStopWork() && !ferror(in) && offset == outBytes.size();
    fclose(in);
    return ok;
}

struct Transfer {
    size_t limit = 0;
    size_t received = 0;
    std::vector<unsigned char>* bytes = nullptr;
    string text;
    string progressVersion;
    int lastReportedPct = -1;
    SteadyClock::time_point startedAt = SteadyClock::now();
    SteadyClock::time_point lastReportAt = SteadyClock::now();
    SteadyClock::time_point speedSampleAt = SteadyClock::now();
    size_t speedSampleBytes = 0;
    double smoothedSpeed = 0.0;
};

void publishDownloadProgress(Transfer& t, size_t nowBytes, size_t totalBytes, bool force = false) {
    if (!t.bytes || totalBytes == 0 || shouldStopWork()) return;
    const auto nowTp = SteadyClock::now();
    const size_t clamped = std::min(nowBytes, totalBytes);
    const int pct = static_cast<int>((clamped * 100ULL) / totalBytes);

    const double sampleSec = std::chrono::duration<double>(nowTp - t.speedSampleAt).count();
    if (sampleSec >= 0.45) {
        const size_t delta = clamped >= t.speedSampleBytes ? (clamped - t.speedSampleBytes) : 0;
        const double instSpeed = static_cast<double>(delta) / sampleSec;
        t.smoothedSpeed = (t.smoothedSpeed <= 1.0) ? instSpeed : (t.smoothedSpeed * 0.65 + instSpeed * 0.35);
        t.speedSampleAt = nowTp;
        t.speedSampleBytes = clamped;
    } else if (t.smoothedSpeed <= 1.0) {
        const double totalSec = std::chrono::duration<double>(nowTp - t.startedAt).count();
        if (totalSec >= 0.25 && clamped > 0) {
            t.smoothedSpeed = static_cast<double>(clamped) / totalSec;
        }
    }

    const auto elapsedSinceReportMs =
        std::chrono::duration_cast<std::chrono::milliseconds>(nowTp - t.lastReportAt).count();
    if (!force && pct == t.lastReportedPct && elapsedSinceReportMs < 120) {
        return;
    }

    t.lastReportedPct = pct;
    t.lastReportAt = nowTp;

    string msg = "正在下载 ZhenFlow " + t.progressVersion + " · " +
                 zf::ota::formatDownloadProgress(clamped, totalBytes);
    setSnapshot(zf::OtaState::Downloading,
                t.progressVersion,
                msg,
                pct,
                clamped,
                totalBytes,
                t.smoothedSpeed);
}

int onTransferProgress(void* clientp, curl_off_t dltotal, curl_off_t dlnow, curl_off_t, curl_off_t) {
    if (shouldStopWork()) return 1;
    auto* t = static_cast<Transfer*>(clientp);
    if (t && t->bytes && t->limit > 0) {
        const size_t total = dltotal > 0 ? static_cast<size_t>(dltotal) : t->limit;
        const size_t now = dlnow > 0 ? static_cast<size_t>(dlnow) : t->received;
        publishDownloadProgress(*t, now, total, false);
    }
    return 0;
}

size_t receive(char* data, size_t size, size_t count, void* opaque) {
    if (shouldStopWork()) return 0;
    auto& t = *static_cast<Transfer*>(opaque);
    const size_t len = size * count;
    if (len == 0) return 0;
    if (len > t.limit - t.received) return 0;
    if (t.bytes) {
        const auto* raw = reinterpret_cast<const unsigned char*>(data);
        t.bytes->insert(t.bytes->end(), raw, raw + len);
    } else {
        t.text.append(data, len);
    }
    t.received += len;
    if (t.bytes && t.limit > 0) {
        publishDownloadProgress(t, t.received, t.limit, t.received == t.limit);
    }
    return len;
}

bool fetch(const string& filename, Transfer& t, bool noCacheQuery, long& outHttpStatus, CURLcode& outCurlCode) {
    outHttpStatus = 0;
    outCurlCode = CURLE_FAILED_INIT;
    if (shouldStopWork()) return false;
    CURL* curl = curl_easy_init();
    if (!curl) return false;

    string base = zf::ota::buildOtaBaseUrl("");
    string url = base + filename;
    if (noCacheQuery) {
        url += "?t=" + std::to_string(static_cast<long long>(std::time(nullptr)));
    }

    struct curl_slist* headers = nullptr;
    headers = curl_slist_append(headers, "Cache-Control: no-cache");
    headers = curl_slist_append(headers, "User-Agent: ZhenFlow-Native/" ZF_APP_VERSION);

    t.startedAt = SteadyClock::now();
    t.lastReportAt = t.startedAt;
    t.speedSampleAt = t.startedAt;
    t.speedSampleBytes = 0;
    t.smoothedSpeed = 0.0;

    curl_easy_setopt(curl, CURLOPT_URL, url.c_str());
    curl_easy_setopt(curl, CURLOPT_HTTPHEADER, headers);
    curl_easy_setopt(curl, CURLOPT_NOSIGNAL, 1L);
    curl_easy_setopt(curl, CURLOPT_FOLLOWLOCATION, 1L);
    curl_easy_setopt(curl, CURLOPT_TCP_KEEPALIVE, 1L);
    curl_easy_setopt(curl, CURLOPT_BUFFERSIZE, t.bytes ? (256L * 1024L) : (16L * 1024L));
    curl_easy_setopt(curl, CURLOPT_CONNECTTIMEOUT, 10L);
    curl_easy_setopt(curl, CURLOPT_TIMEOUT, t.bytes ? 600L : 12L);
    curl_easy_setopt(curl, CURLOPT_LOW_SPEED_LIMIT, 512L);
    curl_easy_setopt(curl, CURLOPT_LOW_SPEED_TIME, 45L);
    curl_easy_setopt(curl, CURLOPT_FAILONERROR, 1L);
    curl_easy_setopt(curl, CURLOPT_NOPROGRESS, 0L);
    curl_easy_setopt(curl, CURLOPT_XFERINFOFUNCTION, onTransferProgress);
    curl_easy_setopt(curl, CURLOPT_XFERINFODATA, &t);
    curl_easy_setopt(curl, CURLOPT_WRITEFUNCTION, receive);
    curl_easy_setopt(curl, CURLOPT_WRITEDATA, &t);

    outCurlCode = curl_easy_perform(curl);
    curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &outHttpStatus);
    curl_slist_free_all(headers);
    curl_easy_cleanup(curl);

    if (outCurlCode != CURLE_OK || outHttpStatus != 200) {
        brls::Logger::warning("OTA: fetch {} failed rc={} http={} received={}/{}",
                              filename, static_cast<int>(outCurlCode), outHttpStatus, t.received, t.limit);
        return false;
    }
    return true;
}

void pruneOldUpdatesDir(int keepMinVersion) {
    DIR* dir = opendir(zf::ota::kUpdatesDir);
    if (!dir) return;
    std::vector<string> toRemove;
    while (auto* entry = readdir(dir)) {
        string name = entry->d_name;
        if (name.rfind("ZhenFlow-", 0) != 0) continue;
        size_t ext = name.rfind('.');
        if (ext == string::npos || ext <= 9) continue;
        string suffix = name.substr(ext);
        if (suffix != ".nro" && suffix != ".json" && suffix != ".part") continue;
        string ver = name.substr(9, ext - 9);
        int code = zf::ota::versionNumber(ver);
        if (suffix == ".part" || (code > 0 && code < keepMinVersion)) {
            string full = string(zf::ota::kUpdatesDir) + "/" + name;
            if (full != g_argv0) toRemove.push_back(full);
        }
    }
    closedir(dir);
    for (const auto& p : toRemove) {
        remove(p.c_str());
    }
}

void sleepInterruptibleMs(int totalMs) {
    int left = totalMs;
    while (left > 0 && !shouldStopWork()) {
        int step = std::min(left, 50);
        usleep(static_cast<useconds_t>(step) * 1000U);
        left -= step;
    }
}

bool downloadSingleShotAndInstall(const Release& r, string& outError) {
    ensureParentDirs(g_targetPath);
    cleanupLegacyTempFiles(g_targetPath);

    if (validNroOnDisk(r, g_targetPath)) {
        brls::Logger::info("OTA: target {} already matches {}", g_targetPath, r.version);
        pruneOldUpdatesDir(zf::ota::versionNumber(r.version));
        return true;
    }

    std::vector<unsigned char> nroBytes;
    try {
        nroBytes.reserve(r.size);
    } catch (const std::bad_alloc&) {
        outError = "可用内存不足，建议按住 R 键从完整模式启动后再更新";
        return false;
    }

    bool downloaded = false;
    CURLcode lastRc = CURLE_OK;
    long lastHttp = 0;

    for (int attempt = 1; attempt <= 2 && !shouldStopWork(); ++attempt) {
        nroBytes.clear();
        Transfer t;
        t.limit = r.size;
        t.bytes = &nroBytes;
        t.progressVersion = r.version;

        if (attempt == 1) {
            setSnapshot(zf::OtaState::Downloading,
                        r.version,
                        "正在下载 ZhenFlow " + r.version + " · 0% (0.0 / " +
                            zf::ota::formatDownloadProgress(r.size, 0) + ")",
                        0,
                        0,
                        r.size,
                        0.0);
        } else {
            setSnapshot(zf::OtaState::Downloading,
                        r.version,
                        "网络波动，正在重新完整下载 ZhenFlow " + r.version + " (第 2 次)...",
                        0,
                        0,
                        r.size,
                        0.0);
        }

        if (fetch("ZhenFlow-" + r.version + ".nro", t, false, lastHttp, lastRc) &&
            nroBytes.size() == r.size) {
            downloaded = true;
            break;
        }
        if (attempt < 2 && !shouldStopWork()) {
            sleepInterruptibleMs(1500);
        }
    }

    if (shouldStopWork()) return false;
    if (!downloaded) {
        if (lastHttp > 0 && lastHttp != 200) {
            outError = "更新包下载失败（HTTP " + std::to_string(lastHttp) + "），请重试";
        } else if (lastRc == CURLE_OPERATION_TIMEDOUT) {
            outError = "下载超时，请检查网络连接后重试";
        } else {
            outError = "下载中断，请检查网络后点击重试";
        }
        return false;
    }

    setSnapshot(zf::OtaState::Verifying,
                r.version,
                "下载完成，正在校验安装包完整性 (SHA-256)...",
                100,
                r.size,
                r.size,
                0.0);

    if (!validNroBuffer(r, nroBytes)) {
        outError = "安装包 SHA-256 校验未通过，请重试下载";
        return false;
    }

    setSnapshot(zf::OtaState::Installing,
                r.version,
                "校验通过，正在写入新版本到 SD 卡，请勿关闭电源...",
                100,
                r.size,
                r.size,
                0.0);

    if (!writeVerifiedNroDirectly(nroBytes, r, g_targetPath, outError)) {
        return false;
    }

    pruneOldUpdatesDir(zf::ota::versionNumber(r.version));
    brls::Logger::info("OTA: installed {} directly at {}", r.version, g_targetPath);
    return true;
}

void syncSelfFromUpdatesDirIfNeeded() {
    if (!zf::ota::isUpdatesDirPath(g_argv0) || g_argv0 == g_targetPath) return;
    if (access(g_argv0.c_str(), F_OK) != 0) return;

    string srcSha;
    size_t srcSize = 0;
    if (!computeFileSha256(g_argv0, srcSha, srcSize, true)) return;

    string dstSha;
    size_t dstSize = 0;
    if (computeFileSha256(g_targetPath, dstSha, dstSize, true) && dstSize == srcSize && dstSha == srcSha) {
        pruneOldUpdatesDir(zf::ota::versionNumber(ZF_APP_VERSION));
        return;
    }

    std::vector<unsigned char> buf;
    if (!readFileIntoBuffer(g_argv0, buf)) return;
    Release r{ZF_APP_VERSION, srcSha, "", srcSize};
    string err;
    if (writeVerifiedNroDirectly(buf, r, g_targetPath, err)) {
        brls::Logger::info("OTA: self-healed {} -> {}", g_argv0, g_targetPath);
        pruneOldUpdatesDir(zf::ota::versionNumber(ZF_APP_VERSION));
        romfsInit();
    }
}

void joinWorkerLocked() {
    if (g_workerValid) {
        pthread_join(g_workerTid, nullptr);
        g_workerValid = false;
    }
}

struct PthreadTask {
    std::function<void()> fn;
};

void* otaWorkerEntry(void* arg) {
    auto* task = static_cast<PthreadTask*>(arg);
    if (task) {
        try {
            if (task->fn) task->fn();
        } catch (const std::exception& e) {
            brls::Logger::error("OTA worker exception: {}", e.what());
        } catch (...) {
            brls::Logger::error("OTA worker unknown exception");
        }
        delete task;
    }
    return nullptr;
}

bool startWorkerPthread(std::function<void()> fn) {
    std::lock_guard<std::mutex> lk(g_threadMutex);
    joinWorkerLocked();

    auto* task = new PthreadTask{std::move(fn)};
    pthread_attr_t attr{};
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, kOtaThreadStackSize);
    int rc = pthread_create(&g_workerTid, &attr, &otaWorkerEntry, task);
    pthread_attr_destroy(&attr);
    if (rc != 0) {
        delete task;
        brls::Logger::error("OTA: pthread_create failed rc={}", rc);
        return false;
    }
    g_workerValid = true;
    return true;
}

} // namespace

namespace zf {

void initUpdater(int argc, char* argv[]) {
    g_shuttingDown.store(false, std::memory_order_release);
    g_cancelled.store(false, std::memory_order_release);
    g_argv0 = (argc > 0 && argv && argv[0]) ? string(argv[0]) : "";

    std::vector<string> existing;
    for (const char* cand : kForwarderCandidates) {
        if (access(cand, F_OK) == 0) existing.emplace_back(cand);
    }
    g_targetPath = ota::resolvePrimaryInstallPath(g_argv0, existing);
    cleanupLegacyTempFiles(g_targetPath);
    {
        std::lock_guard<std::mutex> lk(g_stateMutex);
        g_snapshot.state = OtaState::Checking;
        g_snapshot.currentVersion = ZF_APP_VERSION;
        g_snapshot.latestVersion.clear();
        g_snapshot.targetPath = g_targetPath;
        g_snapshot.message = "正在检查服务器最新版本...";
        g_snapshot.progressPercent = 0;
        g_snapshot.receivedBytes = 0;
        g_snapshot.totalBytes = 0;
        g_snapshot.speedBytesPerSec = 0.0;
        g_snapshot.canHotReload = envHasNextLoad();
    }
    brls::Logger::info("OTA: init argv0='{}' target='{}' hasNextLoad={}",
                       g_argv0, g_targetPath, envHasNextLoad() ? "true" : "false");
}

void setOtaListener(OtaListener listener) {
    std::lock_guard<std::mutex> lk(g_stateMutex);
    g_listener = std::move(listener);
}

void finishStartupOta() {
    g_cancelled.store(true, std::memory_order_release);
    {
        std::lock_guard<std::mutex> lk(g_stateMutex);
        g_listener = nullptr;
    }
    std::lock_guard<std::mutex> lk(g_threadMutex);
    joinWorkerLocked();
}

void syncAfterOtaRestart() {
    if (g_shuttingDown.load(std::memory_order_acquire)) return;
    setSnapshot(OtaState::UpToDate, ZF_APP_VERSION, "已是最新版本 v" ZF_APP_VERSION, 100, 0, 0, 0.0);
    if (ota::isUpdatesDirPath(g_argv0) && g_argv0 != g_targetPath) {
        // Synchronous self-heal BEFORE main app starts so no background OTA thread overlaps with UI.
        syncSelfFromUpdatesDirIfNeeded();
    }
}

bool applyInstalledUpdateNow() {
    if (!envHasNextLoad()) {
        brls::Application::quit();
        return false;
    }
    string path;
    {
        std::lock_guard<std::mutex> lk(g_stateMutex);
        path = g_targetPath;
    }
    if (R_SUCCEEDED(envSetNextLoad(path.c_str(), (path + " --ota-started").c_str()))) {
        brls::Logger::info("OTA: hot-reloading {}", path);
        brls::Application::getPlatform()->exitToHomeMode(false);
        brls::Application::quit();
        return true;
    }
    brls::Application::quit();
    return false;
}

OtaSnapshot getOtaSnapshot() {
    std::lock_guard<std::mutex> lk(g_stateMutex);
    return g_snapshot;
}

void startSilentOtaCheck() {
    if (g_shuttingDown.load(std::memory_order_acquire)) return;
    {
        std::lock_guard<std::mutex> lk(g_stateMutex);
        if (g_snapshot.state == OtaState::ReadyToRestart ||
            g_snapshot.state == OtaState::Downloading ||
            g_snapshot.state == OtaState::Verifying ||
            g_snapshot.state == OtaState::Installing) {
            return;
        }
    }

    bool expected = false;
    if (!g_inFlight.compare_exchange_strong(expected, true)) return;

    g_cancelled.store(false, std::memory_order_release);
    setSnapshot(OtaState::Checking, "", "正在后台检查新版本...", 0, 0, 0, 0.0);

    bool started = startWorkerPthread([]() {
        struct Guard {
            ~Guard() { g_inFlight.store(false, std::memory_order_release); }
        } guard;

        if (shouldStopWork()) return;

        const int current = ota::versionNumber(ZF_APP_VERSION);
        std::optional<Release> remote;
        CURLcode lastRc = CURLE_OK;
        long lastHttp = 0;

        Transfer manifestTransfer;
        manifestTransfer.limit = 4096;
        if (fetch("latest.json", manifestTransfer, true, lastHttp, lastRc)) {
            remote = parseRelease(manifestTransfer.text);
        }

        if (shouldStopWork()) return;

        if (!remote) {
            string errMsg = (lastRc == CURLE_OPERATION_TIMEDOUT)
                                ? "检查更新超时，请稍后重试"
                                : "无法连接更新服务，请稍后重试";
            setSnapshot(OtaState::Error, "", errMsg, 0, 0, 0, 0.0);
            return;
        }

        const int remoteVer = ota::versionNumber(remote->version);
        if (remoteVer <= current) {
            brls::Logger::info("OTA(silent): up to date (installed {}, published {})", ZF_APP_VERSION, remote->version);
            setSnapshot(OtaState::UpToDate,
                        remote->version,
                        "当前已是最新版本 v" + remote->version,
                        100,
                        0,
                        0,
                        0.0);
            return;
        }

        brls::Logger::info("OTA(silent): update available {} -> {} ({} bytes)",
                           ZF_APP_VERSION, remote->version, remote->size);
        setSnapshot(OtaState::UpdateAvailable,
                    remote->version,
                    "发现新版本 v" + remote->version + "，可立即更新",
                    0,
                    0,
                    remote->size,
                    0.0);
    });

    if (!started) {
        g_inFlight.store(false, std::memory_order_release);
        setSnapshot(OtaState::Error, "", "更新检查启动失败", 0, 0, 0, 0.0);
    }
}

void startBlockingOtaCheck() {
    if (g_shuttingDown.load(std::memory_order_acquire)) return;
    {
        std::lock_guard<std::mutex> lk(g_stateMutex);
        if (g_snapshot.state == OtaState::ReadyToRestart) return;
    }

    bool expected = false;
    if (!g_inFlight.compare_exchange_strong(expected, true)) return;

    g_cancelled.store(false, std::memory_order_release);
    setSnapshot(OtaState::Checking, "", "正在检查服务器最新版本...", 0, 0, 0, 0.0);

    bool started = startWorkerPthread([]() {
        struct Guard {
            ~Guard() { g_inFlight.store(false, std::memory_order_release); }
        } guard;

        if (shouldStopWork()) return;

        const int current = ota::versionNumber(ZF_APP_VERSION);
        std::optional<Release> remote;
        CURLcode lastRc = CURLE_OK;
        long lastHttp = 0;

        for (int attempt = 1; attempt <= 2 && !shouldStopWork(); ++attempt) {
            Transfer manifestTransfer;
            manifestTransfer.limit = 4096;
            if (attempt == 2) {
                setSnapshot(OtaState::Checking, "", "网络连接较慢，正在重试检查更新...", 0, 0, 0, 0.0);
            }
            if (fetch("latest.json", manifestTransfer, true, lastHttp, lastRc)) {
                remote = parseRelease(manifestTransfer.text);
                if (remote) break;
                brls::Logger::warning("OTA: invalid release manifest signature/format");
                break;
            }
            if (attempt < 2 && !shouldStopWork()) {
                sleepInterruptibleMs(1200);
            }
        }

        if (shouldStopWork()) return;

        if (!remote) {
            string errMsg = (lastRc == CURLE_OPERATION_TIMEDOUT)
                                ? "检查更新超时，请确认 Switch 已连接网络"
                                : "无法连接更新服务，请检查网络或跳过进入当前版本";
            setSnapshot(OtaState::Error, "", errMsg, 0, 0, 0, 0.0);
            return;
        }

        const int remoteVer = ota::versionNumber(remote->version);
        if (remoteVer <= current) {
            brls::Logger::info("OTA: up to date (installed {}, published {})", ZF_APP_VERSION, remote->version);
            setSnapshot(OtaState::UpToDate,
                        remote->version,
                        "当前已是最新版本 v" + remote->version,
                        100,
                        0,
                        0,
                        0.0);
            return;
        }

        string errMsg;
        const bool installed = downloadSingleShotAndInstall(*remote, errMsg);
        if (shouldStopWork()) return;

        if (!installed) {
            setSnapshot(OtaState::Error,
                        remote->version,
                        errMsg.empty() ? "更新失败，请点击重试" : errMsg,
                        0,
                        0,
                        remote->size,
                        0.0);
            return;
        }

        setSnapshot(OtaState::ReadyToRestart,
                    remote->version,
                    "已更新至 ZhenFlow v" + remote->version + "，请重新启动应用生效",
                    100,
                    remote->size,
                    remote->size,
                    0.0);
    });

    if (!started) {
        g_inFlight.store(false, std::memory_order_release);
        setSnapshot(OtaState::Error, "", "更新线程初始化失败，请重试或跳过", 0, 0, 0, 0.0);
    }
}

void shutdownUpdater() {
    g_shuttingDown.store(true, std::memory_order_release);
    finishStartupOta();
}

} // namespace zf
#endif
