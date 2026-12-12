import Revise.Edit

/-!
# The union string

`Replica` replays concurrent edits over a union string: the document with
deleted characters put back. In `src/replica.ts` the union string is a
plain string plus run-length subsequences, rebuilt for each replay from the
deleted text which edits carry, and thrown away afterwards.

Here each character of the union string is a cell which records the edit
that inserted it (none for the starting text) and the edits that deleted
it. Edits have natural-number ids, ordered as Replica orders
`[clock, site]`.

A *view* is the set of edits someone has seen. A cell is visible in a view
when its insertion has been seen and none of its deletions have.
-/

set_option linter.unusedSectionVars false

namespace Revise

structure Cell (α : Type) where
  c : α
  insertedBy : Option Nat
  deletedBy : List Nat
  deriving DecidableEq, Repr

/-- A set of edit ids. -/
abbrev View := Nat → Bool

variable {α : Type} [DecidableEq α]

def visible (v : View) (x : Cell α) : Bool :=
  (x.insertedBy.all v) && !(x.deletedBy.any v)

/-- The text of a union string, in a view. -/
def text (v : View) (u : List (Cell α)) : List α :=
  (u.filter (visible v)).map Cell.c

/--
Lifts an edit, made against the text of `u` in view `v`, onto `u`, as edit
`id`. Cells which are not visible in `v` are kept and skipped.

An insertion goes immediately after the character to its left in the
author's text: before any cells the author could not see at that point.
This is Replica's rule for keeping a run of typing together.
-/
def lift (v : View) (id : Nat) : Edit α → List (Cell α) → Option (List (Cell α))
  | .insert c :: e, u => (lift v id e u).map (⟨c, some id, []⟩ :: ·)
  | [], [] => some []
  | e, x :: u =>
    if visible v x then
      match e with
      | .retain :: e => (lift v id e u).map (x :: ·)
      | .delete d :: e =>
        if x.c = d then (lift v id e u).map ({x with deletedBy := id :: x.deletedBy} :: ·)
        else none
      | _ => none
    else (lift v id e u).map (x :: ·)
  | _, [] => none
termination_by e u => e.length + u.length

/-- The view `v` with edit `id` added. -/
def View.add (v : View) (id : Nat) : View := fun n => v n || n == id

/-- Edit `id` appears nowhere in `u`. -/
def Fresh (id : Nat) (u : List (Cell α)) : Prop :=
  ∀ x ∈ u, x.insertedBy ≠ some id ∧ id ∉ x.deletedBy

/-! ## Steps -/

section Steps

variable (v : View) (id : Nat) (e : Edit α) (u : List (Cell α)) (x : Cell α) (c d : α)

@[simp] theorem lift_insert :
    lift v id (.insert c :: e) u = (lift v id e u).map (⟨c, some id, []⟩ :: ·) := by
  rw [lift]

@[simp] theorem lift_nil_nil : lift v id ([] : Edit α) [] = some [] := by
  rw [lift]

@[simp] theorem lift_retain_nil : lift v id (.retain :: e) ([] : List (Cell α)) = none := by
  rw [lift] <;> simp

@[simp] theorem lift_delete_nil : lift v id (.delete d :: e) ([] : List (Cell α)) = none := by
  rw [lift] <;> simp

@[simp] theorem lift_retain_cons :
    lift v id (.retain :: e) (x :: u) =
      if visible v x then (lift v id e u).map (x :: ·)
      else (lift v id (.retain :: e) u).map (x :: ·) := by
  rw [lift]

@[simp] theorem lift_delete_cons :
    lift v id (.delete d :: e) (x :: u) =
      if visible v x then
        (if x.c = d then (lift v id e u).map ({x with deletedBy := id :: x.deletedBy} :: ·)
         else none)
      else (lift v id (.delete d :: e) u).map (x :: ·) := by
  rw [lift]

@[simp] theorem lift_nil_cons :
    lift v id ([] : Edit α) (x :: u) =
      if visible v x then none else (lift v id [] u).map (x :: ·) := by
  rw [lift]
  all_goals simp

theorem lift_hidden (h : visible v x = false) (he : ∀ c e', e ≠ .insert c :: e') :
    lift v id e (x :: u) = (lift v id e u).map (x :: ·) := by
  rcases e with _ | ⟨_ | d | c, e⟩
  · simp [h]
  · simp [h]
  · simp [h]
  · exact (he _ _ rfl).elim

@[simp] theorem text_nil (v : View) : text v ([] : List (Cell α)) = [] := rfl

@[simp] theorem text_cons :
    text v (x :: u) = if visible v x then x.c :: text v u else text v u := by
  simp only [text, List.filter_cons]
  split <;> simp

end Steps

theorem any_add_of_not_mem {v : View} {id : Nat} {l : List Nat} (h : id ∉ l) :
    l.any (v.add id) = l.any v := by
  induction l with
  | nil => rfl
  | cons n l ih =>
    simp only [List.mem_cons, not_or] at h
    have hne : (n == id) = false := beq_false_of_ne (Ne.symm h.1)
    simp only [List.any_cons, ih h.2]
    simp [View.add, hne]

theorem visible_add_of_fresh {v : View} {id : Nat} {x : Cell α}
    (h1 : x.insertedBy ≠ some id) (h2 : id ∉ x.deletedBy) :
    visible (v.add id) x = visible v x := by
  simp only [visible, any_add_of_not_mem h2]
  cases hx : x.insertedBy with
  | none => rfl
  | some i =>
    rw [hx] at h1
    have : (i == id) = false := beq_false_of_ne (fun h => h1 (by rw [h]))
    simp [View.add, this]

theorem visible_new {v : View} {id : Nat} (c : α) :
    visible (v.add id) (⟨c, some id, []⟩ : Cell α) = true := by
  simp [visible, View.add]

theorem visible_deleted {v : View} {id : Nat} (x : Cell α) :
    visible (v.add id) {x with deletedBy := id :: x.deletedBy} = false := by
  simp [visible, View.add]

/--
**Lifting is applying.** Lifting an edit onto the union string succeeds
exactly when the edit applies to the text its author saw, and the text of
the result, in the author's view plus the edit itself, is what the edit
produces.

With the view of everything a replica has, this is why Replica can apply
an edit directly when it has seen everything the replica has: replaying
it over the union string would give the same text.
-/
theorem lift_text {v : View} {id : Nat} (hv : v id = false) :
    ∀ (n : Nat) (e : Edit α) (u : List (Cell α)), e.length + u.length ≤ n →
    Fresh id u → (lift v id e u).map (text (v.add id)) = apply e (text v u) := by
  intro n
  induction n with
  | zero =>
    intro e u hn _
    have he : e = [] := List.eq_nil_of_length_eq_zero (by omega)
    have hu : u = [] := List.eq_nil_of_length_eq_zero (by omega)
    subst he hu; simp
  | succ n ih =>
    intro e u hn hf
    have hfu : Fresh id u.tail := fun x hx => hf x (List.mem_of_mem_tail hx)
    rcases e with _ | ⟨_ | d | c, e⟩
    · -- nothing left to do: every remaining cell must be hidden
      rcases u with _ | ⟨x, u⟩
      · simp
      · have hx := hf x (by simp)
        have hvis := visible_add_of_fresh (v := v) hx.1 hx.2
        have := ih [] u (by simp at hn ⊢; omega) hfu
        by_cases h : visible v x = true
        · simp [h, apply]
        · simp only [Bool.not_eq_true] at h
          simp only [lift_nil_cons, h, text_cons, Bool.false_eq_true, ite_false]
          rw [← this]
          cases lift v id [] u <;> simp [hvis, h]
    · rcases u with _ | ⟨x, u⟩
      · simp [apply]
      · have hx := hf x (by simp)
        have hvis := visible_add_of_fresh (v := v) hx.1 hx.2
        by_cases h : visible v x = true
        · have := ih e u (by simp at hn; omega) hfu
          simp only [lift_retain_cons, h, ite_true, text_cons, apply_retain_cons]
          rw [← this]
          cases lift v id e u <;> simp [hvis, h]
        · have := ih (.retain :: e) u (by simp at hn ⊢; omega) hfu
          simp only [Bool.not_eq_true] at h
          simp only [lift_retain_cons, h, text_cons]
          simp only [Bool.false_eq_true, ite_false] at this ⊢
          rw [← this]
          cases lift v id (.retain :: e) u <;> simp [hvis, h]
    · rcases u with _ | ⟨x, u⟩
      · simp [apply]
      · have hx := hf x (by simp)
        have hvis := visible_add_of_fresh (v := v) hx.1 hx.2
        by_cases h : visible v x = true
        · have := ih e u (by simp at hn; omega) hfu
          simp only [lift_delete_cons, h, ite_true, text_cons, apply_delete_cons]
          by_cases hc : x.c = d
          · subst hc
            simp only [ite_true]
            rw [← this]
            cases lift v id e u <;> simp [visible_deleted]
          · have hc' : ¬ d = x.c := fun h' => hc h'.symm
            simp [hc, hc']
        · have := ih (.delete d :: e) u (by simp at hn ⊢; omega) hfu
          simp only [Bool.not_eq_true] at h
          simp only [lift_delete_cons, h, text_cons]
          simp only [Bool.false_eq_true, ite_false] at this ⊢
          rw [← this]
          cases lift v id (.delete d :: e) u <;> simp [hvis, h]
    · have := ih e u (by simp at hn; omega) hf
      simp only [lift_insert, apply_insert]
      rw [← this]
      cases lift v id e u <;> simp [visible_new]

end Revise
