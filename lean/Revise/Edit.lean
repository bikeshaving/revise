/-!
# Edits

A character-level model of `Edit` from `src/edit.ts`.

Revise stores an edit as runs: `[position, deleted, inserted, ..., length]`,
or internally as two run-length subsequences plus the inserted and deleted
text. Expanded to one entry per character, that is a list of operations:
keep a character, delete a character (recording which), or insert one.
Everything here is about that expanded form, which has the same meaning
and is easier to reason about.

Like Revise, an edit records the text it deletes, so it can be inverted.
-/

namespace Revise

inductive Op (α : Type) where
  | retain
  | delete (c : α)
  | insert (c : α)
  deriving DecidableEq, Repr

abbrev Edit (α : Type) := List (Op α)

variable {α : Type} [DecidableEq α]

/--
Applies an edit to a text. Fails if the edit is for a text of a different
length, or if a character it deletes is not the one it recorded.
-/
def apply : Edit α → List α → Option (List α)
  | [], [] => some []
  | .insert c :: e, s => (apply e s).map (c :: ·)
  | .retain :: e, c :: s => (apply e s).map (c :: ·)
  | .delete d :: e, c :: s => if d = c then apply e s else none
  | _, _ => none

@[simp] theorem apply_nil_nil : apply ([] : Edit α) [] = some [] := rfl
@[simp] theorem apply_nil_cons (c : α) (s : List α) :
    apply ([] : Edit α) (c :: s) = none := rfl
@[simp] theorem apply_insert (c : α) (e : Edit α) (s : List α) :
    apply (.insert c :: e) s = (apply e s).map (c :: ·) := by
  cases s <;> rfl
@[simp] theorem apply_retain_cons (c : α) (e : Edit α) (s : List α) :
    apply (.retain :: e) (c :: s) = (apply e s).map (c :: ·) := rfl
@[simp] theorem apply_retain_nil (e : Edit α) :
    apply (.retain :: e) ([] : List α) = none := rfl
@[simp] theorem apply_delete_cons (d c : α) (e : Edit α) (s : List α) :
    apply (.delete d :: e) (c :: s) = if d = c then apply e s else none := rfl
@[simp] theorem apply_delete_nil (d : α) (e : Edit α) :
    apply (.delete d :: e) ([] : List α) = none := rfl

theorem apply_nil {s t : List α} (h : apply ([] : Edit α) s = some t) :
    s = [] ∧ t = [] := by
  cases s with
  | nil => simp at h; exact ⟨rfl, h⟩
  | cons => simp at h

/-! ## Invert -/

def Op.invert : Op α → Op α
  | .retain => .retain
  | .delete c => .insert c
  | .insert c => .delete c

/-- Swaps insertions and deletions. -/
def invert (e : Edit α) : Edit α := e.map Op.invert

/-- An edit's inverse takes its result back to where it started. -/
theorem apply_invert {e : Edit α} {s t : List α} (h : apply e s = some t) :
    apply (invert e) t = some s := by
  induction e generalizing s t with
  | nil =>
    obtain ⟨rfl, rfl⟩ := apply_nil h
    rfl
  | cons op e ih =>
    cases op with
    | retain =>
      cases s with
      | nil => simp at h
      | cons c s =>
        simp at h
        obtain ⟨t', h', rfl⟩ := h
        simp [invert, Op.invert]
        exact ih h'
    | delete d =>
      cases s with
      | nil => simp at h
      | cons c s =>
        simp at h
        obtain ⟨rfl, h'⟩ := h
        simp [invert, Op.invert]
        exact ih h'
    | insert c =>
      simp at h
      obtain ⟨t', h', rfl⟩ := h
      simp [invert, Op.invert]
      exact ih h'

/-! ## Compose -/

/--
Composes two consecutive edits into one. Text deleted by the first edit
comes before text inserted by the second at the same position, as in
Revise. The result is not normalized: a character which is deleted and
then typed again stays deleted and inserted.
-/
def compose : Edit α → Edit α → Edit α
  | .delete c :: a, b => .delete c :: compose a b
  | a, .insert c :: b => .insert c :: compose a b
  | .retain :: a, .retain :: b => .retain :: compose a b
  | .retain :: a, .delete c :: b => .delete c :: compose a b
  | .insert c :: a, .retain :: b => .insert c :: compose a b
  | .insert _ :: a, .delete _ :: b => compose a b
  | _, _ => []
termination_by a b => a.length + b.length

/-- Applying a composed edit is applying one edit and then the other. -/
theorem apply_compose {a b : Edit α} {s t u : List α}
    (ha : apply a s = some t) (hb : apply b t = some u) :
    apply (compose a b) s = some u := by
  induction a, b using compose.induct generalizing s t u with
  | case1 c a b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha
      obtain ⟨rfl, ha⟩ := ha
      rw [compose]; simp
      exact ih ha hb
  | case2 a c b hne ih =>
    simp at hb
    obtain ⟨u', hb, rfl⟩ := hb
    rw [compose]
    · simp; exact ih ha hb
    · exact hne
  | case3 a b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha
      obtain ⟨t', ha, rfl⟩ := ha
      simp at hb
      obtain ⟨u', hb, rfl⟩ := hb
      rw [compose]; simp
      exact ih ha hb
  | case4 a c b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha
      obtain ⟨t', ha, rfl⟩ := ha
      simp at hb
      obtain ⟨rfl, hb⟩ := hb
      rw [compose]; simp
      exact ih ha hb
  | case5 c a b ih =>
    simp at ha
    obtain ⟨t', ha, rfl⟩ := ha
    simp at hb
    obtain ⟨u', hb, rfl⟩ := hb
    rw [compose]; simp
    exact ih ha hb
  | case6 c a d b ih =>
    simp at ha
    obtain ⟨t', ha, rfl⟩ := ha
    simp at hb
    obtain ⟨rfl, hb⟩ := hb
    rw [compose]
    exact ih ha hb
  | case7 a b h1 h2 h3 h4 h5 h6 =>
    -- Every other shape of input is impossible, or is [] and [].
    rcases a with _ | ⟨_ | d | c, a⟩ <;> rcases b with _ | ⟨_ | d' | c', b⟩
    all_goals first
      | exact (h1 _ _ rfl).elim
      | exact (h2 _ _ rfl).elim
      | exact (h3 _ _ rfl rfl).elim
      | exact (h4 _ _ _ rfl rfl).elim
      | exact (h5 _ _ _ rfl rfl).elim
      | exact (h6 _ _ _ _ rfl rfl).elim
      | skip
    · obtain ⟨rfl, rfl⟩ := apply_nil ha
      obtain ⟨-, rfl⟩ := apply_nil hb
      simp [compose]
    · obtain ⟨rfl, rfl⟩ := apply_nil ha
      simp at hb
    · obtain ⟨rfl, rfl⟩ := apply_nil ha
      simp at hb
    · cases s with
      | nil => simp at ha
      | cons x s =>
        simp at ha
        obtain ⟨t', _, rfl⟩ := ha
        simp at hb
    · simp at ha
      obtain ⟨t', _, rfl⟩ := ha
      simp at hb

end Revise
