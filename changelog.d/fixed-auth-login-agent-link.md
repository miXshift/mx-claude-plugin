- **Signing in from an agent shows the sign-in link at once.** When an agent runs
  `mixshift auth login` and it would sign in with a link and a code (in a remote or
  cloud session, with `--mode device`, or when the browser does not open), it now
  prints the link and code and returns right away, with the next command to finish
  sign-in, instead of waiting up to 10 minutes while the link stays out of sight. In a
  terminal, sign-in works as before. When the email is missing, or a code runs out, the
  message now says how to sign in with a link and a code.
