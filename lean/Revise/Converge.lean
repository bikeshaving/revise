import Revise.Replay

/-!
# Convergence

A replica keeps its log sorted by id. Two replicas which have received the
same messages, in whatever order and with whatever duplicates, therefore
hold the same log and so the same document.
-/

set_option linter.unusedSectionVars false

namespace Revise

variable {α : Type} [DecidableEq α]

/-- A replica's log: the messages it has, in id order. -/
def sortLog (l : List (Msg α)) : List (Msg α) := l.mergeSort (fun a b => a.id ≤ b.id)

theorem sortLog_pairwise (l : List (Msg α)) :
    (sortLog l).Pairwise (fun a b => a.id ≤ b.id) := by
  have := List.pairwise_mergeSort (le := fun (a b : Msg α) => decide (a.id ≤ b.id))
    (by intro a b c h1 h2; simp at *; omega) (by intro a b; simp; omega) l
  simpa [sortLog] using this

/--
**Convergence.** Messages received in two different orders give the same
log, and so the same document, as long as no two messages share an id.
-/
theorem converge {l1 l2 : List (Msg α)} (hp : l1.Perm l2)
    (hid : ∀ m ∈ l1, ∀ m' ∈ l1, m.id = m'.id → m = m') (u : List (Cell α)) :
    replay u (sortLog l1) = replay u (sortLog l2) := by
  have : sortLog l1 = sortLog l2 := by
    apply List.Perm.eq_of_pairwise (le := fun a b => a.id ≤ b.id)
    · intro a b ha hb h1 h2
      have ha' : a ∈ l1 := (List.mergeSort_perm l1 _).mem_iff.mp ha
      have hb' : b ∈ l1 := hp.mem_iff.mpr ((List.mergeSort_perm l2 _).mem_iff.mp hb)
      exact hid a ha' b hb' (by omega)
    · exact sortLog_pairwise l1
    · exact sortLog_pairwise l2
    · exact (List.mergeSort_perm l1 _).trans (hp.trans (List.mergeSort_perm l2 _).symm)
  rw [this]

/--
The view of everything: a cell is visible when nothing has deleted it.
This is the document a replica shows.
-/
def everything : View := fun _ => true

/-! ## The three-peer example, replayed

`Claims.lean` shows that `transform` puts `C` in different places depending
on the path. Replaying over the union string puts it before `A`, where its
author typed it relative to `b`, whatever order the messages arrive in.
-/

def exA : Msg Char := ⟨1, fun _ => false, [.retain, .insert 'A']⟩
def exB : Msg Char := ⟨2, fun _ => false, [.delete 'b']⟩
def exC : Msg Char := ⟨3, fun _ => false, [.insert 'C', .retain]⟩

theorem example_replay :
    (replay (base ['b']) [exA, exB, exC]).map (text everything) = some ['C', 'A'] := by
  simp [exA, exB, exC, base, visible, everything]

theorem example_wellFormed : WellFormed ['b'] [exA, exB, exC] := by
  have h1 : WellFormed ['b'] [exA] :=
    WellFormed.snoc (l := []) (u := base ['b']) .nil (by simp) (by simp [exA])
      (by simp [Closed]) (by simp) (by simp [exA, base, visible])
  have h2 : WellFormed ['b'] [exA, exB] :=
    WellFormed.snoc (l := [exA]) (u := base ['b']) h1 (by simp [exA, exB]) (by simp [exB])
      (by simp [Closed, exB]) (by simp [exB]) (by simp [exB, base, visible])
  exact WellFormed.snoc (l := [exA, exB]) (u := base ['b']) h2 (by simp [exA, exB, exC])
    (by simp [exC]) (by simp [Closed, exC]) (by simp [exC]) (by simp [exC, base, visible])

end Revise
