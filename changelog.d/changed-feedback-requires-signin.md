- **Sending feedback now needs a MixShift sign-in.** `mixshift feedback` sends only
  when you are signed in, or when a service credential is set up on the machine. With
  neither, it sends nothing, exits with an error, and tells you to run
  `mixshift auth login` first. Feedback used to go in without a name, so the MixShift
  team could not see who sent it or reply to you.
