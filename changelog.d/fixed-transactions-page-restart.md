- **A transactions pull that gets interrupted now starts over instead of failing again and again.** Amazon
  stops accepting a page's link to the next one soon after it is issued, so a job that lost its
  connection kept getting refused. Claude now restarts that pull and works in short date ranges, so
  little is repeated.
