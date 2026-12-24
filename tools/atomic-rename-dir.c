#if defined(__linux__)
#  define _GNU_SOURCE
#endif

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#if defined(__linux__)
#  ifndef RENAME_NOREPLACE
#    define RENAME_NOREPLACE 1U
#  endif
#  ifndef RENAME_EXCHANGE
#    define RENAME_EXCHANGE 2U
#  endif
#endif

static int valid_rel_path(const char *path, int single_component) {
  if (!path || path[0] == '\0' || path[0] == '/') return 0;
  const char *p = path;
  while (*p != '\0') {
    const char *start = p;
    while (*p != '\0' && *p != '/') p++;
    size_t len = (size_t)(p - start);
    if (len == 0) return 0;
    if ((len == 1 && start[0] == '.') ||
        (len == 2 && start[0] == '.' && start[1] == '.')) {
      return 0;
    }
    if (*p == '/') {
      if (single_component) return 0;
      p++;
      if (*p == '\0') return 0;
    }
  }
  return 1;
}

static int report_errno(const char *op, int err, int code) {
  fprintf(stderr, "%s: errno=%d: %s\n", op, err, strerror(err));
  return code;
}

int main(int argc, char **argv) {
  if (argc != 5) {
    fprintf(stderr, "usage: atomic-rename-dir <noreplace|exchange> <parent> <source-rel> <target-name>\n");
    return 2;
  }
  const char *mode = argv[1];
  const char *parent = argv[2];
  const char *source = argv[3];
  const char *target = argv[4];

  int exchange = 0;
  if (strcmp(mode, "exchange") == 0) {
    exchange = 1;
  } else if (strcmp(mode, "noreplace") != 0) {
    fprintf(stderr, "invalid mode\n");
    return 2;
  }
  if (!parent || parent[0] == '\0' ||
      !valid_rel_path(source, 0) ||
      !valid_rel_path(target, 1)) {
    fprintf(stderr, "invalid path argument\n");
    return 2;
  }

  int dirfd = open(parent, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
  if (dirfd < 0) {
    int err = errno;
    return report_errno("open", err, (err == ELOOP || err == ENOTDIR) ? 4 : 1);
  }

  struct stat st;
  if (fstatat(dirfd, source, &st, AT_SYMLINK_NOFOLLOW) != 0) {
    int err = errno;
    close(dirfd);
    return report_errno("fstatat(source)", err, 1);
  }
  if (!S_ISDIR(st.st_mode)) {
    close(dirfd);
    return report_errno("source", ENOTDIR, 4);
  }
  if (exchange) {
    if (fstatat(dirfd, target, &st, AT_SYMLINK_NOFOLLOW) != 0) {
      int err = errno;
      close(dirfd);
      return report_errno("fstatat(target)", err, 1);
    }
    if (!S_ISDIR(st.st_mode)) {
      close(dirfd);
      return report_errno("target", ENOTDIR, 4);
    }
  }

  int rc;
#if defined(__APPLE__)
  unsigned int flags = exchange ? RENAME_SWAP : RENAME_EXCL;
  rc = renameatx_np(dirfd, source, dirfd, target, flags);
#elif defined(__linux__)
  unsigned int flags = exchange ? RENAME_EXCHANGE : RENAME_NOREPLACE;
  rc = renameat2(dirfd, source, dirfd, target, flags);
#else
#  error "atomic directory rename unavailable on this platform"
#endif

  if (rc != 0) {
    int err = errno;
    close(dirfd);
    if (err == EEXIST || err == ENOTEMPTY) {
      return report_errno("rename", err, 3);
    }
    return report_errno("rename", err, 1);
  }

  close(dirfd);
  return 0;
}
