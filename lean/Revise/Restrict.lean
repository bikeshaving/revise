import Revise.Union

/-!
# Restricting to a set of edits

`restrict P u` is the union string as it would be if only the edits in `P`
had happened: cells inserted by other edits are dropped, and deletions by
other edits are forgotten.
-/

set_option linter.unusedSectionVars false

namespace Revise

variable {α : Type} [DecidableEq α]

def restrictCell (P : View) (x : Cell α) : Cell α :=
  {x with deletedBy := x.deletedBy.filter P}

def restrict (P : View) (u : List (Cell α)) : List (Cell α) :=
  (u.filter (fun x => x.insertedBy.all P)).map (restrictCell P)

@[simp] theorem restrictCell_c (P : View) (x : Cell α) : (restrictCell P x).c = x.c := rfl
@[simp] theorem restrictCell_insertedBy (P : View) (x : Cell α) :
    (restrictCell P x).insertedBy = x.insertedBy := rfl

@[simp] theorem restrict_nil (P : View) : restrict P ([] : List (Cell α)) = [] := rfl

theorem restrictCell_deleted {P : View} {id : Nat} (hP : P id = true) (x : Cell α) :
    restrictCell P {x with deletedBy := id :: x.deletedBy} =
      {restrictCell P x with deletedBy := id :: (restrictCell P x).deletedBy} := by
  simp [restrictCell, List.filter_cons, hP]

theorem restrict_cons (P : View) (x : Cell α) (u : List (Cell α)) :
    restrict P (x :: u) =
      if x.insertedBy.all P then restrictCell P x :: restrict P u else restrict P u := by
  simp only [restrict, List.filter_cons]
  split <;> simp

/-- Within `P`, restricting does not change what a view of a subset of `P` sees. -/
theorem visible_restrictCell {v P : View} (hvP : ∀ n, v n = true → P n = true)
    (x : Cell α) : visible v (restrictCell P x) = visible v x := by
  simp only [visible, restrictCell]
  congr 2
  induction x.deletedBy with
  | nil => rfl
  | cons n l ih =>
    simp only [List.filter_cons]
    by_cases hn : P n = true
    · simp [hn, ih]
    · have : v n = false := by
        cases h : v n
        · rfl
        · exact absurd (hvP n h) hn
      simp [hn, this, ih]

theorem hidden_of_not_inserted {v P : View} (hvP : ∀ n, v n = true → P n = true)
    {x : Cell α} (hx : x.insertedBy.all P = false) : visible v x = false := by
  simp only [visible]
  cases h : x.insertedBy with
  | none => simp [h] at hx
  | some j =>
    simp [h] at hx
    have : v j = false := by
      cases hv : v j
      · rfl
      · exact absurd (hvP j hv) (by simp [hx])
    simp [this]

/-- What a view of a subset of `P` sees does not change when restricting to `P`. -/
theorem text_restrict {v P : View} (hvP : ∀ n, v n = true → P n = true)
    (u : List (Cell α)) : text v (restrict P u) = text v u := by
  induction u with
  | nil => rfl
  | cons x u ih =>
    rw [restrict_cons]
    by_cases hx : x.insertedBy.all P = true
    · simp [hx, visible_restrictCell hvP, ih]
    · simp only [Bool.not_eq_true] at hx
      simp [hx, hidden_of_not_inserted hvP hx, ih]

/--
**An edit inside `P`.** Lifting commutes with restricting to `P`, for an edit
in `P` whose author saw only edits in `P`. The cells which restricting
drops are ones the author could not see, and an insertion goes before
those, so dropping them first does not move it.
-/
theorem lift_restrict_in {v P : View} {id : Nat}
    (hvP : ∀ n, v n = true → P n = true) (hP : P id = true) :
    ∀ (n : Nat) (e : Edit α) (u : List (Cell α)), e.length + u.length ≤ n →
    (lift v id e u).map (restrict P) = lift v id e (restrict P u) := by
  intro n
  induction n with
  | zero =>
    intro e u hn
    have he : e = [] := List.eq_nil_of_length_eq_zero (by omega)
    have hu : u = [] := List.eq_nil_of_length_eq_zero (by omega)
    subst he hu; simp
  | succ n ih =>
    intro e u hn
    -- The step for the rest of the union string, as an equation about `lift`.
    have step : ∀ (e' : Edit α) (u' : List (Cell α)), e'.length + u'.length ≤ n →
        ∀ w, lift v id e' u' = some w → lift v id e' (restrict P u') = some (restrict P w) := by
      intro e' u' h w hw
      have := ih e' u' h
      rw [hw] at this
      exact this.symm
    have stepNone : ∀ (e' : Edit α) (u' : List (Cell α)), e'.length + u'.length ≤ n →
        lift v id e' u' = none → lift v id e' (restrict P u') = none := by
      intro e' u' h hw
      have := ih e' u' h
      rw [hw] at this
      exact this.symm
    by_cases hins : ∃ c e', e = .insert c :: e'
    · obtain ⟨c, e, rfl⟩ := hins
      have hl := hn; simp at hl
      cases hw : lift v id e u with
      | none => simp [hw, stepNone e u (by omega) hw]
      | some w =>
        simp [hw, step e u (by omega) w hw, restrict_cons, hP, restrictCell]
    have he : ∀ c e', e ≠ .insert c :: e' := fun c e' h => hins ⟨c, e', h⟩
    rcases u with _ | ⟨x, u⟩
    · rcases e with _ | ⟨_ | d | c, e⟩
      · simp
      · simp
      · simp
      · exact (he _ _ rfl).elim
    have hl : e.length + u.length ≤ n := by simp at hn; omega
    by_cases hx : x.insertedBy.all P = true
    · have hvis := visible_restrictCell hvP (v := v) x
      rw [restrict_cons, if_pos hx]
      by_cases h : visible v x = true
      · rcases e with _ | ⟨_ | d | c, e⟩
        · simp [h, hvis]
        · have hl' : e.length + u.length ≤ n := by simp at hl; omega
          cases hw : lift v id e u with
          | none => simp [h, hvis, hw, stepNone e u hl' hw]
          | some w => simp [h, hvis, hw, step e u hl' w hw, restrict_cons, hx]
        · have hl' : e.length + u.length ≤ n := by simp at hl; omega
          by_cases hc : x.c = d
          · cases hw : lift v id e u with
            | none => simp [h, hvis, hc, hw, stepNone e u hl' hw]
            | some w =>
              simp [h, hvis, hc, hw, step e u hl' w hw, restrict_cons, hx]
              simp [restrictCell, List.filter_cons, hP]
          · simp [h, hvis, hc]
        · exact (he _ _ rfl).elim
      · simp only [Bool.not_eq_true] at h
        have h' : visible v (restrictCell P x) = false := by rw [hvis]; exact h
        rw [lift_hidden v id e u x h he, lift_hidden v id e (restrict P u) _ h' he]
        cases hw : lift v id e u with
        | none => simp [hw, stepNone e u hl hw]
        | some w => simp [hw, step e u hl w hw, restrict_cons, hx]
    · simp only [Bool.not_eq_true] at hx
      have h := hidden_of_not_inserted hvP hx
      rw [restrict_cons, if_neg (by simp [hx]), lift_hidden v id e u x h he]
      cases hw : lift v id e u with
      | none => simp [hw, stepNone e u hl hw]
      | some w => simp [hw, step e u hl w hw, restrict_cons, hx]

/--
**An edit outside `P`.** Lifting an edit which is not in `P` does not change
the union string restricted to `P`.
-/
theorem lift_restrict_out {v P : View} {id : Nat} (hP : P id = false) :
    ∀ (n : Nat) (e : Edit α) (u u' : List (Cell α)), e.length + u.length ≤ n →
    lift v id e u = some u' → restrict P u' = restrict P u := by
  intro n
  induction n with
  | zero =>
    intro e u u' hn h
    have he : e = [] := List.eq_nil_of_length_eq_zero (by omega)
    have hu : u = [] := List.eq_nil_of_length_eq_zero (by omega)
    subst he hu; simp at h; subst h; rfl
  | succ n ih =>
    intro e u u' hn h
    by_cases hins : ∃ c e', e = .insert c :: e'
    · obtain ⟨c, e, rfl⟩ := hins
      simp at h hn
      obtain ⟨w, hw, rfl⟩ := h
      rw [restrict_cons, if_neg (by simp [hP])]
      exact ih e u w (by omega) hw
    have he : ∀ c e', e ≠ .insert c :: e' := fun c e' h => hins ⟨c, e', h⟩
    rcases u with _ | ⟨x, u⟩
    · rcases e with _ | ⟨_ | d | c, e⟩
      · simp at h; subst h; rfl
      · simp at h
      · simp at h
      · exact (he _ _ rfl).elim
    have hl : e.length + u.length ≤ n := by simp at hn; omega
    by_cases h' : visible v x = true
    · rcases e with _ | ⟨_ | d | c, e⟩
      · simp [h'] at h
      · simp [h'] at h
        obtain ⟨w, hw, rfl⟩ := h
        rw [restrict_cons, restrict_cons, ih e u w (by simp at hl; omega) hw]
      · simp [h'] at h
        obtain ⟨rfl, w, hw, rfl⟩ := h
        rw [restrict_cons, restrict_cons, ih e u w (by simp at hl; omega) hw]
        simp [restrictCell, List.filter_cons, hP]
      · exact (he _ _ rfl).elim
    · simp only [Bool.not_eq_true] at h'
      rw [lift_hidden v id e u x h' he] at h
      simp at h
      obtain ⟨w, hw, rfl⟩ := h
      rw [restrict_cons, restrict_cons, ih e u w hl hw]

end Revise
