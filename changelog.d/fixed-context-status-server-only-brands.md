- **`mixshift context status` now names every brand your team's store holds, not only the
  ones set up on this computer.** A brand with no folder here, whether retired or simply never
  pulled, used to be left out without a word, so it could look gone while the server still kept
  it. Status now lists each one with its state (`on the server only` or `retired`, with who
  retired it and how to bring it back), prints how many brands are local and how many are on
  the server, and still lists the server's brands when nothing is set up locally. With `--json`
  these come back as `server_only` and `brand_counts`. Bulk `context sync`, `pull` and `push`
  name the same brands they skip.
