#!/usr/bin/awk -f
# parse-history.awk -- flatten `lore history` (full format) into one TSV line per revision:
#   number \t signature \t date \t creator \t message
# Message lines are joined with \x1f (unit separator). Tabs in messages become spaces.
#
# Input block (as printed by lore 0.10 / 0.12):
#   Revision  : 11
#   Signature : a549...
#   *uefn.*CompatibilityVersion: 43.00      (metadata lines, ignored)
#   Branch    : 01a1...
#   Date      : Thu, 12 Nov 2026 00:57:53 +0000
#       [Automatic Backup] 3 changes        (message, indented)
#   Creator   : Naotsun
#   Committer : Naotsun

function flush() {
  if (num != "") {
    gsub(/\t/, " ", msg)
    printf "%s\t%s\t%s\t%s\t%s\n", num, sig, date, creator, msg
  }
  num = ""; sig = ""; date = ""; creator = ""; msg = ""
}

/^Revision *: / { flush(); num = $0; sub(/^Revision *: */, "", num); next }
/^Signature *: / { sig = $0; sub(/^Signature *: */, "", sig); next }
/^Date *: /      { date = $0; sub(/^Date *: */, "", date); next }
/^Creator *: /   { creator = $0; sub(/^Creator *: */, "", creator); next }
/^    / {
  line = substr($0, 5)
  msg = (msg == "") ? line : msg "\037" line
  next
}
END { flush() }
