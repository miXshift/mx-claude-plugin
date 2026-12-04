- **Signing in from a remote or cloud session no longer hangs.** In Claude Code on the
  web, the claude.ai app, Cowork or an SSH shell, your browser cannot reach the machine
  the session runs on, so `mixshift auth login` used to wait on a browser sign-in that
  could never finish. It now gives you a link and a code instead, and says why. On your
  own computer the browser sign-in stops after 5 minutes and tells you what to do next
  (sign in with a code, or run it again), rather than waiting with no end. In chat, say "sign in to MixShift", open the
  link, and enter the code.
