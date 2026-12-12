import Revise.Restrict

/-!
# Replaying a log

A replica's log is a list of messages in id order. Each message carries an
edit, its id, and the set of edits its author had seen (in `src/replica.ts`
this is the `seen` map, rebuilt from `parents`).

The document is the replay of the log over the union string, starting from
the shared starting text. Every replica sorts its log the same way, so
replicas with the same messages hold the same document. What has to be
shown is that the replay always succeeds and does what each author meant.
-/

set_option linter.unusedSectionVars false

namespace Revise

variable {α : Type} [DecidableEq α]

structure Msg (α : Type) where
  id : Nat
  seen : View
  edit : Edit α

/-- The union string for a starting text. -/
def base (s : List α) : List (Cell α) := s.map (fun c => ⟨c, none, []⟩)

def replay : List (Cell α) → List (Msg α) → Option (List (Cell α))
  | u, [] => some u
  | u, m :: ms => (lift m.seen m.id m.edit u).bind (replay · ms)

@[simp] theorem replay_nil (u : List (Cell α)) : replay u [] = some u := rfl
@[simp] theorem replay_cons (u : List (Cell α)) (m : Msg α) (ms : List (Msg α)) :
    replay u (m :: ms) = (lift m.seen m.id m.edit u).bind (replay · ms) := rfl

theorem replay_append (u : List (Cell α)) (l : List (Msg α)) (m : Msg α) :
    replay u (l ++ [m]) = (replay u l).bind (lift m.seen m.id m.edit) := by
  induction l generalizing u with
  | nil => simp
  | cons m' l ih =>
    simp only [List.cons_append, replay_cons]
    cases lift m'.seen m'.id m'.edit u <;> simp [ih]

/-- The edits which are in `P` saw only edits in `P`. -/
def Closed (P : View) (l : List (Msg α)) : Prop :=
  ∀ m ∈ l, P m.id = true → ∀ n, m.seen n = true → P n = true

/--
**Replaying a subset.** Restricting the replay of a log to a set of edits `P`
gives the replay of just the edits in `P`, as long as every edit in `P`
saw only edits in `P`.
-/
theorem replay_filter {P : View} :
    ∀ (l : List (Msg α)) (u w : List (Cell α)), Closed P l →
    replay u l = some w → replay (restrict P u) (l.filter (P ·.id)) = some (restrict P w)
  | [], u, w, _, h => by simp at h; subst h; simp
  | m :: ms, u, w, hc, h => by
    simp only [replay_cons, Option.bind_eq_some_iff] at h
    obtain ⟨u1, h1, h2⟩ := h
    have hc' : Closed P ms := fun m' hm' => hc m' (List.mem_cons_of_mem _ hm')
    by_cases hp : P m.id = true
    · have hseen := hc m (List.mem_cons_self) hp
      have := lift_restrict_in (α := α) (v := m.seen) hseen hp _ m.edit u (Nat.le_refl _)
      rw [h1] at this
      simp only [List.filter_cons, hp, ite_true, replay_cons]
      rw [← this]
      simpa using replay_filter ms u1 w hc' h2
    · simp only [Bool.not_eq_true] at hp
      have := lift_restrict_out (α := α) (v := m.seen) hp _ m.edit u u1 (Nat.le_refl _) h1
      simp only [List.filter_cons, hp]
      rw [← this]
      simpa using replay_filter ms u1 w hc' h2

/-! ## Which edits a union string mentions -/

/-- Every edit mentioned in `u` satisfies `S`. -/
def IdsIn (S : Nat → Prop) (u : List (Cell α)) : Prop :=
  ∀ x ∈ u, (∀ i, x.insertedBy = some i → S i) ∧ ∀ i ∈ x.deletedBy, S i

theorem lift_ids {S : Nat → Prop} {v : View} {id : Nat} (hid : S id) :
    ∀ (n : Nat) (e : Edit α) (u u' : List (Cell α)), e.length + u.length ≤ n →
    IdsIn S u → lift v id e u = some u' → IdsIn S u' := by
  intro n
  induction n with
  | zero =>
    intro e u u' hn hu h
    have he : e = [] := List.eq_nil_of_length_eq_zero (by omega)
    have hu' : u = [] := List.eq_nil_of_length_eq_zero (by omega)
    subst he hu'; simp at h; subst h; exact hu
  | succ n ih =>
    intro e u u' hn hu h
    have hcons : ∀ (x : Cell α) (w : List (Cell α)), (∀ i, x.insertedBy = some i → S i) → (∀ i ∈ x.deletedBy, S i) →
        IdsIn S w → IdsIn S (x :: w) := by
      intro x w h1 h2 hw y hy
      simp only [List.mem_cons] at hy
      rcases hy with rfl | hy
      · exact ⟨h1, h2⟩
      · exact hw y hy
    by_cases hins : ∃ c e', e = .insert c :: e'
    · obtain ⟨c, e, rfl⟩ := hins
      simp at h hn
      obtain ⟨w, hw, rfl⟩ := h
      exact hcons _ _ (by intro i hi; simp at hi; exact hi ▸ hid) (by simp)
        (ih e u w (by omega) hu hw)
    have he : ∀ c e', e ≠ .insert c :: e' := fun c e' h => hins ⟨c, e', h⟩
    rcases u with _ | ⟨x, u⟩
    · rcases e with _ | ⟨_ | d | c, e⟩
      · simp at h; subst h; exact hu
      · simp at h
      · simp at h
      · exact (he _ _ rfl).elim
    have hl : e.length + u.length ≤ n := by simp at hn; omega
    have hx := hu x (by simp)
    have hu' : IdsIn S u := fun y hy => hu y (List.mem_cons_of_mem _ hy)
    by_cases h' : visible v x = true
    · rcases e with _ | ⟨_ | d | c, e⟩
      · simp [h'] at h
      · simp [h'] at h
        obtain ⟨w, hw, rfl⟩ := h
        exact hcons _ _ hx.1 hx.2 (ih e u w (by simp at hl; omega) hu' hw)
      · simp [h'] at h
        obtain ⟨-, w, hw, rfl⟩ := h
        refine hcons _ _ hx.1 ?_ (ih e u w (by simp at hl; omega) hu' hw)
        intro i hi
        simp only [List.mem_cons] at hi
        rcases hi with rfl | hi
        · exact hid
        · exact hx.2 i hi
      · exact (he _ _ rfl).elim
    · simp only [Bool.not_eq_true] at h'
      rw [lift_hidden v id e u x h' he] at h
      simp at h
      obtain ⟨w, hw, rfl⟩ := h
      exact hcons _ _ hx.1 hx.2 (ih e u w hl hu' hw)

theorem IdsIn.mono {S T : Nat → Prop} (h : ∀ i, S i → T i) {u : List (Cell α)}
    (hu : IdsIn S u) : IdsIn T u :=
  fun x hx => ⟨fun i hi => h i ((hu x hx).1 i hi), fun i hi => h i ((hu x hx).2 i hi)⟩

theorem restrict_base (P : View) (s : List α) : restrict P (base s) = base s := by
  induction s with
  | nil => rfl
  | cons c s ih =>
    simp only [base, List.map_cons] at ih ⊢
    rw [restrict_cons]
    simp [ih, restrictCell]

/-! ## Well-formed logs -/

/--
A log that replicas can build. Each new message has a new id, saw only
edits already in the log, saw everything that the edits it saw had seen,
and was made against the document of exactly the edits it saw.
-/
inductive WellFormed (s : List α) : List (Msg α) → Prop
  | nil : WellFormed s []
  | snoc {l : List (Msg α)} {m : Msg α} {u : List (Cell α)} :
      WellFormed s l →
      (∀ m' ∈ l, m'.id ≠ m.id) →
      (∀ n, m.seen n = true → ∃ m' ∈ l, m'.id = n) →
      Closed m.seen l →
      replay (base s) (l.filter (m.seen ·.id)) = some u →
      (apply m.edit (text m.seen u)).isSome →
      WellFormed s (l ++ [m])

/--
**Replay never fails.** For a well-formed log, replaying it over the union
string succeeds. Moreover each edit is applied to exactly the text its
author saw: after the edit, the text in its author's view plus the edit
itself is what the edit produced on the author's document.
-/
theorem replay_wellFormed {s : List α} {l : List (Msg α)} (hl : WellFormed s l) :
    ∃ w, replay (base s) l = some w ∧ IdsIn (fun i => ∃ m ∈ l, m.id = i) w := by
  induction hl with
  | nil => exact ⟨base s, rfl, by intro x hx; simp [base] at hx; obtain ⟨c, _, rfl⟩ := hx; simp⟩
  | @snoc l m u _ hfresh hseen hclosed hsub happly ih =>
    obtain ⟨w, hw, hids⟩ := ih
    -- The edit has not seen itself, and the union string does not mention it.
    have hself : m.seen m.id = false := by
      cases h : m.seen m.id
      · rfl
      · obtain ⟨m', hm', heq⟩ := hseen _ h
        exact absurd heq (hfresh m' hm')
    have hfr : Fresh m.id w := by
      intro x hx
      obtain ⟨h1, h2⟩ := hids x hx
      refine ⟨fun h => ?_, fun h => ?_⟩
      · obtain ⟨m', hm', heq⟩ := h1 _ h
        exact hfresh m' hm' heq
      · obtain ⟨m', hm', heq⟩ := h2 _ h
        exact hfresh m' hm' heq
    -- The author's text is the text of the union string in the author's view.
    have hsub' := replay_filter (P := m.seen) l (base s) w hclosed hw
    rw [restrict_base, hsub] at hsub'
    cases hsub'
    have htext : text m.seen w = text m.seen (restrict m.seen w) :=
      (text_restrict (fun _ h => h) w).symm
    have hlift := lift_text hself _ m.edit w (Nat.le_refl _) hfr
    rw [htext] at hlift
    -- So the edit lifts onto the union string.
    obtain ⟨w', hw'⟩ : ∃ w', lift m.seen m.id m.edit w = some w' := by
      cases h : lift m.seen m.id m.edit w with
      | some w' => exact ⟨w', rfl⟩
      | none =>
        rw [h] at hlift
        simp [← hlift] at happly
    refine ⟨w', by rw [replay_append, hw]; exact hw', ?_⟩
    have hmono : ∀ i, (∃ m' ∈ l, m'.id = i) → ∃ m' ∈ l ++ [m], m'.id = i := by
      intro i ⟨m', hm', h⟩
      exact ⟨m', List.mem_append_left _ hm', h⟩
    exact lift_ids ⟨m, by simp, rfl⟩ _ m.edit w w' (Nat.le_refl _) (hids.mono hmono) hw'

end Revise
