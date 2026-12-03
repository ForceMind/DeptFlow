"""Exercise the real Docker Compose bootstrap in a Linux Actions terminal."""
import errno
import os
import pty
import select
import signal
import sys
import time


PROMPT = "请输入口令（不回显）：".encode()
REQUIREMENTS = "口令至少 12 个字符".encode()
PASSWORD = os.environ["ACCOUNT_PASSWORD"].encode()
WRONG_ATTEMPTS = (b"too-short", "密".encode() * 25, b"x" * 1100)


def run_installer(arguments, cancel=False):
    child, terminal = pty.fork()
    if child == 0:
        os.environ.pop("ACCOUNT_PASSWORD", None)
        os.execvp("bash", ["bash", *arguments])

    transcript = bytearray()
    deadline = time.monotonic() + 140
    consumed = 0
    waited = False

    def read_output():
        remaining = deadline - time.monotonic()
        if remaining <= 0 or not select.select([terminal], [], [], remaining)[0]:
            raise AssertionError("Timed out waiting for the interactive installer")
        try:
            data = os.read(terminal, 4096)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            return False
        transcript.extend(data)
        return bool(data)

    def answer(marker, data):
        nonlocal consumed
        while True:
            match = transcript.find(marker, consumed)
            if match != -1:
                consumed = match + len(marker)
                os.write(terminal, data)
                return
            if not read_output():
                raise AssertionError("Installer exited before the expected prompt")

    try:
        if cancel:
            answer(PROMPT, b"\x03")
        else:
            for attempt in WRONG_ATTEMPTS:
                answer(PROMPT, attempt + b"\r")
            # Bracketed paste and an extra multibyte character erased by Backspace.
            answer(PROMPT, b"\x1b[200~" + PASSWORD + "界".encode() + b"\x7f\x1b[201~\r")
        while read_output():
            pass
        _, status = os.waitpid(child, 0)
        waited = True
        for secret in (*WRONG_ATTEMPTS, PASSWORD):
            assert secret not in transcript, "Interactive installer echoed a password"
        if cancel:
            assert os.waitstatus_to_exitcode(status) != 0, "Cancellation unexpectedly succeeded"
            assert "已取消".encode() in transcript, "Missing cancellation feedback"
        else:
            assert os.waitstatus_to_exitcode(status) == 0, "Valid password did not complete installation"
            assert transcript.count(PROMPT) == 4, "Each invalid password must re-prompt in place"
            assert transcript.count(REQUIREMENTS) == 3, "Missing password validation feedback"
    except AssertionError:
        details = bytes(transcript)
        for secret in (*WRONG_ATTEMPTS, PASSWORD):
            details = details.replace(secret, b"[redacted]")
        sys.stderr.write(details.decode(errors="replace")[-5000:])
        raise
    finally:
        os.close(terminal)
        if not waited:
            try:
                os.kill(child, signal.SIGTERM)
            except ProcessLookupError:
                pass
            os.waitpid(child, 0)


run_installer(sys.argv[1:], cancel=True)
run_installer(sys.argv[1:])
print("Interactive bootstrap passed: cancel, retry, paste, Unicode backspace and no password echo.")
