- **Sending feedback now needs a MixShift sign-in.** `mixshift feedback` sends only
  when you are signed in, or when a service credential is set up on the machine. With
  neither, your feedback is not submitted: the command exits with an error and tells you to run
  `mixshift auth login` first. Feedback used to go in without a name, so the MixShift
  team could not see who sent it or reply to you. The message you
  type is also stripped from the usage data the CLI records about the command.
