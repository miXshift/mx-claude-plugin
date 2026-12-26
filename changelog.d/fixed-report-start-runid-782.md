- **Claude no longer waits on a report that never started.** When Amazon turns away a report
  request because too many arrived at once, Claude now sees that no report was requested and asks
  again after the wait, instead of telling you the report is generating. When you ask for several
  reports, it requests them one at a time and tells you which started and which did not.
