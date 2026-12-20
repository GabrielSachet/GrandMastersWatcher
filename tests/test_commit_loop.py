import os
import subprocess
import tempfile
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
GIT = ["git", "-c", "init.defaultBranch=main"]


def sh(*a, cwd=None):
    subprocess.run(a, cwd=cwd, check=True, capture_output=True)


class CommitLoopTests(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        remote = self.tmp / "remote.git"
        sh(*GIT, "init", "--bare", str(remote))
        self.data = self.tmp / "data"
        sh(*GIT, "clone", str(remote), str(self.data))
        sh("git", "config", "user.email", "a@b", cwd=self.data)
        sh("git", "config", "user.name", "t", cwd=self.data)
        (self.data / "x.txt").write_text("0")
        sh("git", "add", "-A", cwd=self.data)
        sh("git", "commit", "-m", "init", cwd=self.data)
        sh("git", "push", "origin", "HEAD:main", cwd=self.data)
        self.calls = self.tmp / "calls.txt"

    def run_loop(self, seconds, writes):
        env = dict(os.environ, DATA_DIR=str(self.data), COMMIT_INTERVAL="1", PUBLISH_MIN_GAP="4",
                   PUBLISH_CMD=f'date +%s >> "{self.calls}"')
        p = subprocess.Popen(["bash", str(ROOT / "scripts" / "commit_loop.sh")], env=env,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        t0 = time.time()
        for delay, text in writes:
            time.sleep(max(0, delay - (time.time() - t0)))
            (self.data / "x.txt").write_text(text)
        time.sleep(max(0, seconds - (time.time() - t0)))
        p.terminate()
        p.wait()
        return [int(x) for x in self.calls.read_text().split()] if self.calls.exists() else []

    def test_no_changes_no_publish(self):
        self.assertEqual(self.run_loop(3, []), [])

    def test_publishes_after_push_and_respects_gap(self):
        # 3 mudancas em ~5 s: o intervalo minimo (4 s) impede uma publicacao por mudanca
        calls = self.run_loop(9, [(0.3, "1"), (2.3, "2"), (4.3, "3")])
        self.assertTrue(1 <= len(calls) <= 3, calls)
        for a, b in zip(calls, calls[1:]):
            self.assertGreaterEqual(b - a, 3)  # tolerancia de 1 s por arredondamento
        log = subprocess.run(["git", "log", "--oneline"], cwd=self.data, capture_output=True, text=True).stdout
        self.assertGreaterEqual(len(log.splitlines()), 3)

    def test_pending_publish_goes_out_after_gap(self):
        # mudanca logo no inicio, depois de uma publicacao recente: a ultima mudanca nao se perde
        calls = self.run_loop(10, [(0.3, "1"), (3.3, "2")])
        self.assertGreaterEqual(len(calls), 2, calls)

    def test_failed_publish_is_retried(self):
        marker = self.tmp / "n"
        cmd = f'echo x >> "{marker}"; [ "$(wc -l < "{marker}")" -ge 2 ]'
        env = dict(os.environ, DATA_DIR=str(self.data), COMMIT_INTERVAL="1", PUBLISH_MIN_GAP="0", PUBLISH_CMD=cmd)
        p = subprocess.Popen(["bash", str(ROOT / "scripts" / "commit_loop.sh")], env=env,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(0.3)
        (self.data / "x.txt").write_text("9")
        time.sleep(5)
        p.terminate()
        p.wait()
        self.assertGreaterEqual(len(marker.read_text().split()), 2)


if __name__ == "__main__":
    unittest.main()
