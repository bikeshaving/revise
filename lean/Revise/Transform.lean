import Revise.Edit

/-!
# Transform

`Edit.transform` in `src/edit.ts`: given two edits made concurrently to the
same text, produce versions of each which apply after the other.

* When both insert at the same position, the first edit's insertion goes
  first.
* Insertions are always kept, including ones inside a range the other edit
  deletes (since bikeshaving/revise#13).
* A character which both edits delete is deleted once.

Revise normalizes the two results. Normalizing never changes what an edit
does to a text, so it does not affect the convergence theorem here; the
`Claims` file shows where it does matter.
-/

namespace Revise

variable {α : Type} [DecidableEq α]

def transform : Edit α → Edit α → Edit α × Edit α
  | .insert c :: a, b =>
    let r := transform a b
    (.insert c :: r.1, .retain :: r.2)
  | a, .insert c :: b =>
    let r := transform a b
    (.retain :: r.1, .insert c :: r.2)
  | .retain :: a, .retain :: b =>
    let r := transform a b
    (.retain :: r.1, .retain :: r.2)
  | .delete c :: a, .retain :: b =>
    let r := transform a b
    (.delete c :: r.1, r.2)
  | .retain :: a, .delete c :: b =>
    let r := transform a b
    (r.1, .delete c :: r.2)
  | .delete _ :: a, .delete _ :: b => transform a b
  | _, _ => ([], [])
termination_by a b => a.length + b.length

/--
**Convergence (TP1).** Two edits made to the same text reach the same text
whichever is applied first, once each is transformed against the other.
-/
theorem transform_converges {a b : Edit α} {s ta tb : List α}
    (ha : apply a s = some ta) (hb : apply b s = some tb) :
    ∃ u, apply (transform a b).1 tb = some u ∧
      apply (transform a b).2 ta = some u := by
  induction a, b using transform.induct generalizing s ta tb with
  | case1 c a b ih =>
    simp at ha
    obtain ⟨ta', ha, rfl⟩ := ha
    obtain ⟨u, h1, h2⟩ := ih ha hb
    rw [transform]
    exact ⟨c :: u, by simp [h1], by simp [h2]⟩
  | case2 a c b hne ih =>
    simp at hb
    obtain ⟨tb', hb, rfl⟩ := hb
    obtain ⟨u, h1, h2⟩ := ih ha hb
    rw [transform]
    · exact ⟨c :: u, by simp [h1], by simp [h2]⟩
    · exact hne
  | case3 a b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨ta', ha, rfl⟩ := ha
      obtain ⟨tb', hb, rfl⟩ := hb
      obtain ⟨u, h1, h2⟩ := ih ha hb
      rw [transform]
      exact ⟨x :: u, by simp [h1], by simp [h2]⟩
  | case4 c a b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨rfl, ha⟩ := ha
      obtain ⟨tb', hb, rfl⟩ := hb
      obtain ⟨u, h1, h2⟩ := ih ha hb
      rw [transform]
      exact ⟨u, by simp [h1], h2⟩
  | case5 a c b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨ta', ha, rfl⟩ := ha
      obtain ⟨rfl, hb⟩ := hb
      obtain ⟨u, h1, h2⟩ := ih ha hb
      rw [transform]
      exact ⟨u, h1, by simp [h2]⟩
  | case6 c a d b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨rfl, ha⟩ := ha
      obtain ⟨rfl, hb⟩ := hb
      rw [transform]
      exact ih ha hb
  | case7 a b h1 h2 h3 h4 h5 h6 =>
    rcases a with _ | ⟨_ | d | c, a⟩ <;> rcases b with _ | ⟨_ | d' | c', b⟩
    all_goals first
      | exact (h1 _ _ rfl).elim
      | exact (h2 _ _ rfl).elim
      | exact (h3 _ _ rfl rfl).elim
      | exact (h4 _ _ _ rfl rfl).elim
      | exact (h5 _ _ _ rfl rfl).elim
      | exact (h6 _ _ _ _ rfl rfl).elim
      | skip
    all_goals
      first
      | (obtain ⟨rfl, rfl⟩ := apply_nil ha
         obtain ⟨-, rfl⟩ := apply_nil hb
         exact ⟨[], by simp [transform], by simp [transform]⟩)
      | (obtain ⟨rfl, rfl⟩ := apply_nil ha; simp at hb)
      | (obtain ⟨rfl, rfl⟩ := apply_nil hb; simp at ha)

/-- The characters an edit inserts, in order. -/
def inserted : Edit α → List α
  | [] => []
  | .insert c :: e => c :: inserted e
  | _ :: e => inserted e

/--
**Insertions are never dropped.** Transforming two edits of the same text
keeps everything each one inserts, in the same order.
-/
theorem inserted_transform {a b : Edit α} {s ta tb : List α}
    (ha : apply a s = some ta) (hb : apply b s = some tb) :
    inserted (transform a b).1 = inserted a ∧
      inserted (transform a b).2 = inserted b := by
  induction a, b using transform.induct generalizing s ta tb with
  | case1 c a b ih =>
    simp at ha
    obtain ⟨ta', ha, rfl⟩ := ha
    have := ih ha hb
    rw [transform]; simp [inserted, this.1, this.2]
  | case2 a c b hne ih =>
    simp at hb
    obtain ⟨tb', hb, rfl⟩ := hb
    have := ih ha hb
    rw [transform]
    · rcases a with _ | ⟨_ | d | c', a⟩
      all_goals simp [inserted, this.1, this.2]
    · exact hne
  | case3 a b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨ta', ha, rfl⟩ := ha
      obtain ⟨tb', hb, rfl⟩ := hb
      have := ih ha hb
      rw [transform]; simp [inserted, this.1, this.2]
  | case4 c a b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨rfl, ha⟩ := ha
      obtain ⟨tb', hb, rfl⟩ := hb
      have := ih ha hb
      rw [transform]; simp [inserted, this.1, this.2]
  | case5 a c b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨ta', ha, rfl⟩ := ha
      obtain ⟨rfl, hb⟩ := hb
      have := ih ha hb
      rw [transform]; simp [inserted, this.1, this.2]
  | case6 c a d b ih =>
    cases s with
    | nil => simp at ha
    | cons x s =>
      simp at ha hb
      obtain ⟨rfl, ha⟩ := ha
      obtain ⟨rfl, hb⟩ := hb
      have := ih ha hb
      rw [transform]; simp [inserted, this.1, this.2]
  | case7 a b h1 h2 h3 h4 h5 h6 =>
    rcases a with _ | ⟨_ | d | c, a⟩ <;> rcases b with _ | ⟨_ | d' | c', b⟩
    all_goals first
      | exact (h1 _ _ rfl).elim
      | exact (h2 _ _ rfl).elim
      | exact (h3 _ _ rfl rfl).elim
      | exact (h4 _ _ _ rfl rfl).elim
      | exact (h5 _ _ _ rfl rfl).elim
      | exact (h6 _ _ _ _ rfl rfl).elim
      | skip
    all_goals
      first
      | (simp [transform, inserted]; done)
      | (obtain ⟨rfl, rfl⟩ := apply_nil ha; simp at hb)
      | (obtain ⟨rfl, rfl⟩ := apply_nil hb; simp at ha)

end Revise
