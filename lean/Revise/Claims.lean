import Revise.Commute

/-!
# What does not hold

Concrete counterexamples, each checked by evaluation. Together with
`Transform.lean` and `Commute.lean` they mark the boundary of what
`transform` can do on its own, and why `Replica` exists.
-/

namespace Revise

open Op

/-! ## Three peers: transform is not path-independent (TP2)

The text is `"b"`. One peer inserts `A` after the `b`, one deletes the `b`,
and one inserts `C` before it. Transforming `C`'s edit around the other two
in different orders puts it in different places, because once the `b` is
gone the two insertions look like a tie at the same position, and the
tie-break decides instead of where they were typed.

A server which orders every edit avoids this by only ever transforming
along one path. Peers without a server cannot, which is why `Replica`
replays over a union string instead of transforming.
-/

def tp2Base : List Char := ['b']
def tp2A : Edit Char := [retain, insert 'A']
def tp2B : Edit Char := [delete 'b']
def tp2C : Edit Char := [insert 'C', retain]

/-- The text once `A` and `B` are both applied. -/
def tp2Doc : Option (List Char) :=
  (apply tp2A tp2Base).bind (apply (transform tp2A tp2B).2)

/-- `C` transformed past `A`, then past `B` as transformed past `A`. -/
def tp2ViaA : Edit Char :=
  (transform (transform tp2A tp2B).2 (transform tp2A tp2C).2).2

/-- `C` transformed past `B`, then past `A` as transformed past `B`. -/
def tp2ViaB : Edit Char :=
  (transform (transform tp2A tp2B).1 (transform tp2B tp2C).2).2

theorem tp2_doc : tp2Doc = some ['A'] := by
  simp [tp2Doc, tp2A, tp2B, tp2Base]

/--
Going around `A` first keeps `C` before `A`, where it was typed. Going
around `B` first, both insertions sit at position 0 once the `b` is gone,
and the tie-break puts `A` first.
-/
theorem tp2_fails :
    tp2Doc.bind (apply tp2ViaA) = some ['C', 'A'] ∧
      tp2Doc.bind (apply tp2ViaB) = some ['A', 'C'] := by
  simp [tp2Doc, tp2ViaA, tp2ViaB, tp2A, tp2B, tp2C, tp2Base]

/-! ## A composed edit which wins ties

`transform_compose_fst` needs the composed edit to be the second argument.
As the first argument it fails: one party deletes `x` and then types `Z`,
composed into one edit, while another types `Y` at the start.
-/

def winBase : List Char := ['x']
def winA : Edit Char := [insert 'Y', retain]
def winB1 : Edit Char := [delete 'x']
def winB2 : Edit Char := [insert 'Z']

theorem composed_this_fails :
    let t := (apply winB1 winBase).bind (apply winB2)
    -- `A` transformed past `B1` and then `B2`, with `B` winning ties:
    t.bind (apply (transform winB2 (transform winB1 winA).2).2) = some ['Z', 'Y'] ∧
    -- `A` transformed past the composed edit, which wins ties:
    t.bind (apply (transform (compose winB1 winB2) winA).2) = some ['Y', 'Z'] := by
  simp [winBase, winA, winB1, winB2]

/-! ## Normalizing a composed edit changes how others transform against it

One party deletes `b` and then types `ba`. Composed, that is "delete `b`,
insert `b`, insert `a`". Normalized, as `Edit.compose` does in Revise, it
becomes "keep `b`, insert `a`": the same change to the text, but it no
longer says that this `b` was deleted. Another party which concurrently
deleted the `b` then gets a different result from the composed edit than
from the two edits it came from.

So two edits which do the same thing to a text are not interchangeable
once other edits are transformed against them.
-/

def normBase : List Char := ['b']
def normA : Edit Char := [delete 'b']
def normB1 : Edit Char := [delete 'b']
def normB2 : Edit Char := [insert 'b', insert 'a']
/-- What normalizing `compose normB1 normB2` gives. -/
def normComposed : Edit Char := [retain, insert 'a']

theorem normalized_same_effect :
    apply (compose normB1 normB2) normBase = some ['b', 'a'] ∧
      apply normComposed normBase = some ['b', 'a'] := by
  simp [normBase, normB1, normB2, normComposed]

theorem normalized_compose_fails :
    -- Past the two edits, or past their raw composition:
    apply (transform (transform normA normB1).1 normB2).1 ['b', 'a'] = some ['b', 'a'] ∧
    apply (transform normA (compose normB1 normB2)).1 ['b', 'a'] = some ['b', 'a'] ∧
    -- Past the normalized composition, the `b` is deleted again:
    apply (transform normA normComposed).1 ['b', 'a'] = some ['a'] := by
  simp [normA, normB1, normB2, normComposed]

end Revise
