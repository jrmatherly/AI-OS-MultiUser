#!/usr/bin/env perl
# kubectl logs ... | public-log.pl: a pod's log as CI may print it, for its log is public.
# OpenShell's gateway logs the first 120 characters of each command as command_preview, and a turn's holds its token.
# The value has no quotes round it, so it is taken to the line's end, whatever is in it. Kept after it are only the
# fields named here, in the one shape that cannot be a token.
use strict;
use warnings;
$| = 1;
while (<STDIN>) {
  s/command_preview.*?((?: (?:sandbox_id|channel_id)=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}| (?:command_len|stdin_len)=\d+)*)$/command_preview=[removed]$1/;
  print;
}
