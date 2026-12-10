- **Sharing a skill now sends its web and template files, and says exactly what it left out.**
  `mixshift share-skill` used to drop a skill's .html, .css, .svg, .xml and template
  files as "not text". They are now sent when they are plain text. Every file that is
  left out is listed on its own line with the real reason (not text, too large, over
  the size cap, a skipped folder, or a possible secret), in the preview and after the
  send. Dotfiles such as `.env` and key or credentials files are never sent. Pointing
  at a .zip or .skill file now tells you to unzip it and point at the folder, instead
  of "Nothing to share".
