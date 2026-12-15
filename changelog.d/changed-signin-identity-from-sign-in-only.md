- **Who you are comes only from your own sign-in, never from a typed address.**
  `mixshift auth login`, `auth device-init` and `auth device-poll` ignore
  `--person-label` and say so in one line: a typed work email is no longer sent to
  the sign-in page and is never saved or reported as you. Sign in as yourself with
  your Google or Microsoft work account. Help text, the sign-in steps and the docs
  no longer point at a shared team login. When you send feedback, Claude now checks
  that you are signed in first and offers to sign you in, so MixShift can see who
  sent it and reply; you can still send it without signing in.
