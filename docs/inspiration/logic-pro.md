# Logic Pro

- **Source:** desktop DAW piano-roll and arrange window (mechanism study, no UI clone)
- **What it is:** the familiar “this is how notes get edited” reference.

## Load-bearing mechanisms

1. **Pointer vs edge.** The body of a note moves pitch and start. The left/right
   edges change duration. The cursor tells you which job you are in.
2. **Velocity is visible on the event.** You can see how hard a note hits without
   opening a separate inspector first. The inspector still edits the exact number.
3. **Undo is an edit history, not a view history.** Changing which track or tool
   you look at does not consume undo. Moving a note does.
4. **Snap is a transport preference.** It can be on or off. Off is still slightly
   quantized so the file does not fill with 1.0000003 beats.

## Steal

- Drag note edges to change length.
- Draw velocity on the note body.
- ⌘Z / ⌘⇧Z for note edits only.
- Snap toggle (⅛ on, 1/32 off).

## Refuse

- Recreating Logic's tool palette, piano-roll inspector, score editor, or mixer.
- A separate velocity lane in this four-bar lab (later, if the roll becomes a
  real editor).
- Quantize-as-magic that hides the performance stage.

## Apply

Now: the MIDI view's performance stage should remain visible as un-quantized
starts and lengths; snap is a user toggle, not a silent rewrite of Stage 3.
