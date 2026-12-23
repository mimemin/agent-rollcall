# Closed sessions in one line: design

Status: approved by the owner on 2026-12-23 (A of three). Changes how the v1 design
shows a closed card.

## Intent

**Owner finding (2026-12-23).** Opening VS Code on a folder not worked in for a while
brings a row of *Closed* cards that have to be removed one at a time. They should not
take that room by default.

## Approaches

A: closed sessions fold into one line at the foot (picked: they stay one click away).
B: forget them after one day instead of seven. C: do not show them at all.

## The design

- A closed session that was not interrupted is no longer a card. It is a row under one
  line at the foot, above the idle line, folded by default:

      ▸ 4 closed sessions                                     Remove all

- A row shows the title, the tool's logo, the time since it last ran and a **×**. A
  click opens the session as the card did. **×** forgets that one, **Remove all**
  forgets every closed one; neither asks, and neither deletes the session itself.
- An **Interrupted** session stays a card: it says work was cut off.
- Whether the line is open is remembered like the idle line's.
- Closed sessions still are not counted in the badge or the status bar, still leave
  after seven days, and keep their slot in the card order.
- A closed row has no hover preview. A session still being read is not listed yet, since
  it may turn out to be interrupted (added after the review).

## Also in this round

The repository icon in a group heading is VS Code's source-control shape (owner,
2026-12-23), drawn for this extension.
