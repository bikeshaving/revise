import Revise.Transform

/-!
# Transforming against a composed edit

When one party composes a run of edits, `b1` then `b2`, and another party
transforms against the composed edit, does it get the same result as
transforming against `b1` and then `b2`?

In this model, yes, when the composed edit is the second argument of
`transform` (it loses ties). `Claims.lean` shows that it fails when the
composed edit wins ties, and when the composed edit is normalized.

The model keeps the order of every insertion and deletion. Revise's run
format cannot say "insert, then delete, at the same position" in a single
triplet, which is why bikeshaving/revise#13 needed touching triplets to get
the same property.
-/

set_option linter.unusedSectionVars false

namespace Revise

variable {α : Type} [DecidableEq α]

/-! ## One step of each definition -/

section Steps

variable (a b : Edit α) (c d : α)

@[simp] theorem transform_insert_left :
    transform (.insert c :: a) b =
      (.insert c :: (transform a b).1, .retain :: (transform a b).2) := by
  rw [transform]

@[simp] theorem transform_nil_insert :
    transform ([] : Edit α) (.insert c :: b) =
      (.retain :: (transform [] b).1, .insert c :: (transform [] b).2) := by
  rw [transform]; intro _ _ h; cases h

@[simp] theorem transform_retain_insert :
    transform (.retain :: a) (.insert c :: b) =
      (.retain :: (transform (.retain :: a) b).1,
        .insert c :: (transform (.retain :: a) b).2) := by
  rw [transform]; intro _ _ h; cases h

@[simp] theorem transform_delete_insert :
    transform (.delete d :: a) (.insert c :: b) =
      (.retain :: (transform (.delete d :: a) b).1,
        .insert c :: (transform (.delete d :: a) b).2) := by
  rw [transform]; intro _ _ h; cases h

@[simp] theorem transform_retain_retain :
    transform (.retain :: a) (.retain :: b) =
      (.retain :: (transform a b).1, .retain :: (transform a b).2) := by
  rw [transform]

@[simp] theorem transform_delete_retain :
    transform (.delete c :: a) (.retain :: b) =
      (.delete c :: (transform a b).1, (transform a b).2) := by
  rw [transform]

@[simp] theorem transform_retain_delete :
    transform (.retain :: a) (.delete c :: b) =
      ((transform a b).1, .delete c :: (transform a b).2) := by
  rw [transform]

@[simp] theorem transform_delete_delete :
    transform (.delete c :: a) (.delete d :: b) = transform a b := by
  rw [transform]

@[simp] theorem transform_nil_nil :
    transform ([] : Edit α) [] = ([], []) := by
  rw [transform] <;> intros <;> contradiction

@[simp] theorem compose_delete_left :
    compose (.delete c :: a) b = .delete c :: compose a b := by
  rw [compose]

@[simp] theorem compose_nil_insert :
    compose ([] : Edit α) (.insert c :: b) = .insert c :: compose [] b := by
  rw [compose]; intro _ _ h; cases h

@[simp] theorem compose_retain_insert :
    compose (.retain :: a) (.insert c :: b) =
      .insert c :: compose (.retain :: a) b := by
  rw [compose]; intro _ _ h; cases h

@[simp] theorem compose_insert_insert :
    compose (.insert d :: a) (.insert c :: b) =
      .insert c :: compose (.insert d :: a) b := by
  rw [compose]; intro _ _ h; cases h

@[simp] theorem compose_retain_retain :
    compose (.retain :: a) (.retain :: b) = .retain :: compose a b := by
  rw [compose]

@[simp] theorem compose_retain_delete :
    compose (.retain :: a) (.delete c :: b) = .delete c :: compose a b := by
  rw [compose]

@[simp] theorem compose_insert_retain :
    compose (.insert c :: a) (.retain :: b) = .insert c :: compose a b := by
  rw [compose]

@[simp] theorem compose_insert_delete :
    compose (.insert c :: a) (.delete d :: b) = compose a b := by
  rw [compose]

@[simp] theorem compose_nil_nil : compose ([] : Edit α) [] = [] := by
  rw [compose] <;> intros <;> contradiction

end Steps

/-! ## The theorem -/

/-- The length of the text an edit applies to. -/
def srcLen : Edit α → Nat
  | [] => 0
  | .insert _ :: e => srcLen e
  | _ :: e => srcLen e + 1

/-- The length of the text an edit produces. -/
def dstLen : Edit α → Nat
  | [] => 0
  | .delete _ :: e => dstLen e
  | _ :: e => dstLen e + 1

@[simp] theorem srcLen_nil : srcLen ([] : Edit α) = 0 := rfl
@[simp] theorem srcLen_retain (e : Edit α) : srcLen (.retain :: e) = srcLen e + 1 := rfl
@[simp] theorem srcLen_delete (c : α) (e : Edit α) :
    srcLen (.delete c :: e) = srcLen e + 1 := rfl
@[simp] theorem srcLen_insert (c : α) (e : Edit α) :
    srcLen (.insert c :: e) = srcLen e := rfl
@[simp] theorem dstLen_nil : dstLen ([] : Edit α) = 0 := rfl
@[simp] theorem dstLen_retain (e : Edit α) : dstLen (.retain :: e) = dstLen e + 1 := rfl
@[simp] theorem dstLen_delete (c : α) (e : Edit α) :
    dstLen (.delete c :: e) = dstLen e := rfl
@[simp] theorem dstLen_insert (c : α) (e : Edit α) :
    dstLen (.insert c :: e) = dstLen e + 1 := rfl

/-- An edit which applies has the lengths of its input and output. -/
theorem lengths_of_apply {e : Edit α} {s t : List α} (h : apply e s = some t) :
    srcLen e = s.length ∧ dstLen e = t.length := by
  induction e generalizing s t with
  | nil => obtain ⟨rfl, rfl⟩ := apply_nil h; simp
  | cons op e ih =>
    cases op with
    | retain =>
      cases s with
      | nil => simp at h
      | cons x s =>
        simp at h; obtain ⟨t', h, rfl⟩ := h
        have := ih h; simp [this.1, this.2]
    | delete d =>
      cases s with
      | nil => simp at h
      | cons x s =>
        simp at h; obtain ⟨rfl, h⟩ := h
        have := ih h; simp [this.1, this.2]
    | insert c =>
      simp at h; obtain ⟨t', h, rfl⟩ := h
      have := ih h; simp [this.1, this.2]

theorem transform_compose_fst_aux (n : Nat) : ∀ (a b1 b2 : Edit α),
    a.length + b1.length + b2.length ≤ n →
    srcLen a = srcLen b1 → dstLen b1 = srcLen b2 →
    (transform a (compose b1 b2)).1 = (transform (transform a b1).1 b2).1 := by
  induction n with
  | zero =>
    intro a b1 b2 hn _ _
    have ha : a = [] := List.eq_nil_of_length_eq_zero (by omega)
    have h1 : b1 = [] := List.eq_nil_of_length_eq_zero (by omega)
    have h2 : b2 = [] := List.eq_nil_of_length_eq_zero (by omega)
    subst ha h1 h2; simp
  | succ n ih =>
    intro a b1 b2 hn h1 h2
    rcases a with _ | ⟨_ | d | c, a⟩ <;> rcases b1 with _ | ⟨_ | e | c1, b1⟩ <;>
      rcases b2 with _ | ⟨_ | f | c2, b2⟩
    all_goals simp at hn h1 h2 ⊢
    all_goals
      first
      | done
      | (rw [ih]
         all_goals first | rfl | ((try simp at hn h1 h2 ⊢) <;> omega)
         done)
      | (rw [← ih]
         all_goals first
           | rfl
           | ((try simp at hn h1 h2 ⊢) <;> omega)
           | (simp; done)
         done)

/--
**Transform commutes with compose, when the composed edit loses ties.**
Transforming `a` against `b1` composed with `b2` gives the same edit as
transforming `a` against `b1` and then against `b2`.
-/
theorem transform_compose_fst {a b1 b2 : Edit α} {s ta t u : List α}
    (ha : apply a s = some ta) (h1 : apply b1 s = some t)
    (h2 : apply b2 t = some u) :
    (transform a (compose b1 b2)).1 = (transform (transform a b1).1 b2).1 := by
  have la := lengths_of_apply ha
  have l1 := lengths_of_apply h1
  have l2 := lengths_of_apply h2
  exact transform_compose_fst_aux _ a b1 b2 (Nat.le_refl _) (by omega) (by omega)

/--
The other half: the composed edit, transformed against `a`, does the same
as `b1` and `b2` transformed one after the other.
-/
theorem transform_compose_snd {a b1 b2 : Edit α} {s ta t u : List α}
    (ha : apply a s = some ta) (h1 : apply b1 s = some t)
    (h2 : apply b2 t = some u) :
    apply (transform a (compose b1 b2)).2 ta =
      apply (compose (transform a b1).2 (transform (transform a b1).1 b2).2) ta := by
  obtain ⟨v, hv1, hv2⟩ := transform_converges ha (apply_compose h1 h2)
  obtain ⟨x, hx1, hx2⟩ := transform_converges ha h1
  obtain ⟨y, hy1, hy2⟩ := transform_converges hx1 h2
  rw [hv2, apply_compose hx2 hy2]
  rw [transform_compose_fst ha h1 h2, hy1] at hv1
  exact hv1.symm

end Revise
