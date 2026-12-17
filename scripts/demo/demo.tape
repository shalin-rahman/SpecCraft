# README demo GIF for SpecCraft, recorded with VHS (https://github.com/charmbracelet/vhs).
#
#   vhs scripts/demo/demo.tape        # run from the repository root
#
# Writes assets/demo.gif. Uses a temporary copy of test/fixtures/membership-app,
# so nothing in this repository changes. Needs bash, git and Node.js on PATH.

Output assets/demo.gif

Set Shell "bash"
Set FontSize 18
Set Width 1200
Set Height 720
Set Padding 24
Set Theme "Catppuccin Mocha"
Set TypingSpeed 45ms

Hide
Type "source scripts/demo/setup.sh && clear" Enter
Sleep 2s
Show

Type "# Approved requirements live in .spec/, versioned with the code" Enter
Sleep 600ms
Type "speccraft status" Enter
Sleep 3s

Type "clear" Enter
Type "# Compare the approved spec with the code" Enter
Sleep 600ms
Type "speccraft sync" Enter
Sleep 5s

Type "clear" Enter
Type "# What does a change to src/membership.js affect?" Enter
Sleep 600ms
Type "speccraft impact --paths src/membership.js" Enter
Sleep 5s

Type "clear" Enter
Type "# Token-budgeted context for an AI agent" Enter
Sleep 600ms
Type "speccraft context REQ-0001 --budget 600 | head -20" Enter
Sleep 6s
