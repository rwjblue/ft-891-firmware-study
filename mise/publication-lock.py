"""Run a publication task under the shared local writer lock (Linux/macOS)."""

import fcntl
import os
import sys
from pathlib import Path


def main() -> None:
    state_home = Path(
        os.environ.get("XDG_STATE_HOME") or Path.home() / ".local" / "state"
    )
    lock_path = state_home / "ft891-publication" / "writer.lock"
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    # Do not unlink the file: all checkouts must lock the same inode.
    with lock_path.open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            sys.exit(
                f"Another local firmware publication task holds {lock_path}; retry after it exits."
            )
        # Replacing this process keeps the lock with Node until it exits, even on interruption.
        os.set_inheritable(lock.fileno(), True)
        os.execvp("node", ["node", *sys.argv[1:]])


if __name__ == "__main__":
    main()
