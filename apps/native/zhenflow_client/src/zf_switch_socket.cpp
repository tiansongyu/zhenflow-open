#ifdef __SWITCH__
#include <sys/socket.h>

extern "C" int __real_socket(int domain, int type, int protocol);

extern "C" int __wrap_socket(int domain, int type, int protocol) {
    // Horizon homebrew has no exec transition. Eden rejects the FreeBSD
    // close-on-exec bit that FFmpeg includes in its TCP socket type.
    return __real_socket(domain, type & ~SOCK_CLOEXEC, protocol);
}
#endif
