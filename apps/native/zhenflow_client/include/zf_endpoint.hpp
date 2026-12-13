#pragma once

#include <algorithm>
#include <array>
#include <cctype>
#include <cstdint>
#include <cstdlib>
#include <string>

#ifndef ZF_DEFAULT_SERVER_URL
#define ZF_DEFAULT_SERVER_URL "http://127.0.0.1:8080"
#endif

namespace zf {

// Returns the configured self-hosted backend endpoint.
// Override at build time via -DZF_DEFAULT_SERVER_URL=\"https://...\" or at runtime
// via the ZHENFLOW_SERVER_URL environment variable.
inline const std::string& defaultDirectServerUrl() {
    static const std::string kUrl = []() {
        if (const char* env = std::getenv("ZHENFLOW_SERVER_URL"); env && *env) {
            std::string s(env);
            while (!s.empty() && s.back() == '/') s.pop_back();
            if (!s.empty()) return s;
        }
        return std::string(ZF_DEFAULT_SERVER_URL);
    }();
    return kUrl;
}

// Zero-regex, zero-bloat scrubber for IPv4 addresses, ports, raw http(s) URLs,
// and low-level socket/libcurl transport messages so the direct server IP can never leak.
inline std::string sanitizeNetworkError(const std::string& raw,
                                        const std::string& fallback = "网络连接失败，请稍后重试") {
    if (raw.empty()) return fallback;

    std::string low = raw;
    std::transform(low.begin(), low.end(), low.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });

    if (low.find("timed out") != std::string::npos || low.find("timeout") != std::string::npos) {
        return "连接超时，请检查网络后重试";
    }
    if (low.find("failed to connect") != std::string::npos ||
        low.find("couldn't connect") != std::string::npos ||
        low.find("could not connect") != std::string::npos ||
        low.find("connection refused") != std::string::npos ||
        low.find("econnrefused") != std::string::npos ||
        low.find("network is unreachable") != std::string::npos ||
        low.find("no route to host") != std::string::npos ||
        low.find("could not resolve") != std::string::npos ||
        low.find("couldn't resolve") != std::string::npos) {
        return "网络连接失败，请检查网络后重试";
    }
    if (low.find("connection reset") != std::string::npos ||
        low.find("broken pipe") != std::string::npos ||
        low.find("recv failure") != std::string::npos ||
        low.find("send failure") != std::string::npos ||
        low.find("empty reply from server") != std::string::npos) {
        return "网络波动导致连接中断，请重试";
    }

    auto eraseAll = [](std::string& s, const std::string& needle) {
        if (needle.empty()) return;
        size_t pos = 0;
        while ((pos = s.find(needle, pos)) != std::string::npos) {
            s.erase(pos, needle.size());
        }
    };

    const std::string& endpoint = defaultDirectServerUrl();
    const size_t schemePos = endpoint.find("://");
    const std::string authority = (schemePos == std::string::npos) ? endpoint : endpoint.substr(schemePos + 3);
    const size_t colonPos = authority.find(':');
    const std::string hostOnly = (colonPos == std::string::npos) ? authority : authority.substr(0, colonPos);

    std::string s = raw;
    eraseAll(s, endpoint);
    eraseAll(s, authority);
    eraseAll(s, hostOnly);

    // Strip any http:// or https:// URL token
    auto stripUrls = [](std::string& str) {
        for (const char* scheme : {"http://", "https://", "HTTP://", "HTTPS://"}) {
            size_t pos = 0;
            while ((pos = str.find(scheme, pos)) != std::string::npos) {
                size_t end = pos;
                while (end < str.size()) {
                    unsigned char c = static_cast<unsigned char>(str[end]);
                    if (std::isspace(c) || c == ')' || c == ',' || c == ';' || c == '"' || c == '\'') break;
                    ++end;
                }
                str.erase(pos, end - pos);
            }
        }
    };
    stripUrls(s);

    // Strip any IPv4[:port] sequence (and optional leading '/')
    auto stripIpv4 = [](std::string& str) {
        size_t i = 0;
        while (i < str.size()) {
            size_t start = i;
            if (str[i] == '/' && i + 1 < str.size() && std::isdigit(static_cast<unsigned char>(str[i + 1]))) {
                ++i;
            }
            if (std::isdigit(static_cast<unsigned char>(str[i]))) {
                size_t cur = i;
                int octets = 0;
                bool ok = true;
                while (octets < 4) {
                    size_t dStart = cur;
                    while (cur < str.size() && std::isdigit(static_cast<unsigned char>(str[cur])) && cur - dStart < 3) {
                        ++cur;
                    }
                    if (cur == dStart) { ok = false; break; }
                    ++octets;
                    if (octets < 4) {
                        if (cur >= str.size() || str[cur] != '.') { ok = false; break; }
                        ++cur;
                    }
                }
                if (ok && octets == 4) {
                    if (cur < str.size() && str[cur] == ':') {
                        size_t pEnd = cur + 1;
                        while (pEnd < str.size() && std::isdigit(static_cast<unsigned char>(str[pEnd]))) ++pEnd;
                        if (pEnd > cur + 1) cur = pEnd;
                    }
                    str.erase(start, cur - start);
                    i = start;
                    continue;
                }
            }
            i = start + 1;
        }
    };
    stripIpv4(s);

    // Collapse multiple spaces and trim punctuation
    std::string out;
    out.reserve(s.size());
    bool prevSpace = false;
    for (char c : s) {
        if (c == ' ' || c == '\t' || c == '\r' || c == '\n') {
            if (!prevSpace) out.push_back(' ');
            prevSpace = true;
        } else {
            out.push_back(c);
            prevSpace = false;
        }
    }
    const char* trimChars = " \t\r\n:/-()";
    size_t a = out.find_first_not_of(trimChars);
    if (a == std::string::npos) return fallback;
    size_t b = out.find_last_not_of(trimChars);
    out = out.substr(a, b - a + 1);
    return out.empty() ? fallback : out;
}

}  // namespace zf
