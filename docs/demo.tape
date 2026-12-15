# Records the demo in docs/demo.gif with VHS (https://github.com/charmbracelet/vhs).
#
# 1. Make an empty folder holding a plan.md with six unticked `- [ ]` steps (the
#    demo used a tiny word-frequency CLI, with a last step that runs
#    `python3 wordfreq.py nope.txt`, so one call fails on screen), and trust it once by starting `claude`
#    there yourself: the trust dialog defaults to "No, exit".
# 2. Point SESSION_PROGRESS_DIR at this repository, then from that folder:
#      vhs /path/to/repo/docs/demo.tape
# 3. If Claude Code showed a usage-limit warning at the right of the footer (a mod cannot hide
#    its standing warnings), paint it out first: find its frames by its yellow, then cover each
#    position with ffmpeg drawbox in the background colour (0x1C1C2C), enabled by frame number.
#    Convert the video:
#      ffmpeg -i raw.mp4 -vf "fps=10,scale=1000:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff:max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle" demo-full.gif
#      gifsicle -O3 --lossy=60 demo-full.gif -o demo.gif
#
# One turn only, paced for a first-time viewer: the band runs untouched for a while,
# then each list is focused, opened, held long enough to read, and closed before the next.
#
# The session runs with your own settings, other plugins and MCP servers off, so only
# this mod draws. Your own CLAUDE.md still loads (--safe-mode would skip it, but it
# also skips --plugin-dir mods), so the appended prompt keeps it off screen.
# `dontAsk` refuses any tool not listed instead of prompting, so a permission
# dialog can never stall the recording. The pauses are fixed because
# `Wait+Screen` reads the top of the terminal's buffer and never sees the band once
# the transcript scrolls.

Output raw.mp4
Set Shell zsh
Set FontSize 15
Set Width 1440
Set Height 860
Set Padding 18
Set Theme "Catppuccin Mocha"
Set TypingSpeed 35ms
# At VHS's default 50 fps the capture falls behind on a window this size and the video plays back
# several times too fast; 10 fps (the gif's own rate) keeps it at real time.
Set Framerate 10

Hide
Type "unset $(env | cut -d= -f1 | grep -E '^CLAUDE')"
Enter
Type `clear && claude --model sonnet --append-system-prompt "This is a short screen-recorded demo. Do not mention memory tools, knowledge bases, or anything this session lacks. Run each shell command as its own plain python3 call in the current directory: no cd, no pipes, no ;, && or 2>&1." --setting-sources project --strict-mcp-config --plugin-dir $SESSION_PROGRESS_DIR --permission-mode dontAsk --allowedTools Read Write Edit Glob Grep TodoWrite TaskCreate TaskUpdate TaskList TaskGet ToolSearch Agent 'Bash(python3 *)'`
Enter
Sleep 7s
Show

# The live band. Let it run untouched first: it appears once the turn has made a few
# calls, and the bar, the step list and the counts move on their own.
# Lists open with the keyboard (VHS has no mouse): ctrl+x tab focuses the band's first
# count, tab moves between counts in their order (calls, rounds, files, reads, then the cost),
# and enter opens the focused one or closes it again.
Type "Implement plan.md step by step, ticking each box when its step is done."
Sleep 1s
Enter
Sleep 14s

# The tool calls: focus, a beat to see which count is focused, open, read, close.
Ctrl+X
Tab
Sleep 1500ms
Enter
Sleep 7s
Enter
Sleep 2500ms

# The files changed, two counts on.
Tab
Sleep 800ms
Tab
Sleep 1500ms
Enter
Sleep 7s
Enter

# The turn takes 35-45 s: wait it out, and let the summary sit before touching it.
Sleep 18s

# The summary. Escape lets go of the count still focused from the live band (only once the
# turn is over: while it runs, escape would interrupt it), so ctrl+x tab starts at the ledger's
# first row, the failed one, then the changed one. First the files changed, then the call that failed.
Escape
Sleep 1500ms
Ctrl+X
Tab
Sleep 1200ms
Tab
Sleep 1500ms
Enter
Sleep 7s
Escape
Sleep 2500ms
Ctrl+X
Tab
Sleep 1500ms
Enter
Sleep 8s
Escape
Sleep 5s
