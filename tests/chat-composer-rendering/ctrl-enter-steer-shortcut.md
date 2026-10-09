# Ctrl+Enter one-shot Steer shortcut

## Prerequisites

- Use the shortcut build in 5910 only; keep 5900 unchanged.
- Focus the composer. For safe automated browser checks, use a fixture mounting the real compiled ThreadComposer with an in-progress turn and Queue default; collect submit payloads without calling a model.

## Steps and expected results

1. Set Queue as the in-progress default. Type a draft and press Ctrl+Enter: exactly one submit uses `mode: steer`.
2. Type a second draft and use the ordinary send key: it still uses Queue. The Queue preference is unchanged.
3. Disable Enter-to-send. Plain Enter inserts a newline; Ctrl+Enter still sends Steer.
4. Shift+Enter and Ctrl+Shift+Enter do not send. IME confirmation, keyCode 229 and repeated Enter events do not send.
5. With slash/file candidates open, Ctrl+Enter sends the literal draft; ordinary Enter still confirms a candidate.
6. Empty or disabled composers emit no submit. Images, files and skills remain in the submitted payload.
7. With no active turn, Ctrl+Enter sends normally. Restore settings after testing.

## Cleanup and rollback

- Close the isolated test page and restore its temporary settings.
- Do not send messages to real model tasks merely to test keyboard routing.
- Preserve the previous 5910 container and require zero active turns before any rollback.
