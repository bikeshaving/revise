# Revise in Lean

A model of Revise's edits and of `Replica`, with machine-checked proofs of
the claims the TypeScript code relies on. Lean 4 core only, no Mathlib.

```sh
cd lean
lake build
```

The build fails if any proof is missing. `#print axioms` on every theorem
below shows only Lean's standard axioms (`propext`, `Quot.sound`,
`Classical.choice`).

## The model

Revise stores an edit as runs, `[position, deleted, inserted, ..., length]`.
Here an edit is the same thing one character at a time: a list of
`retain`, `delete c` and `insert c`. Like Revise, an edit records the text
it deletes, so `apply` checks it and `invert` can restore it.

`Replica` is modelled as a union string of cells. Each cell records the
edit which inserted it and the edits which deleted it. A *view* is a set of
edit ids, and a cell is visible in a view when its insertion has been seen
and none of its deletions have. `src/replica.ts` builds the same structure
during a replay from strings and run-length subsequences, and throws it
away afterwards.

## What is proved

### Edits (`Edit.lean`, `Transform.lean`)

| Theorem | Claim |
|---|---|
| `apply_invert` | An edit's inverse takes its result back to its input. |
| `apply_compose` | Applying `compose a b` is applying `a` and then `b`. |
| `transform_converges` | **TP1.** Two concurrent edits reach the same text in either order once each is transformed against the other. |
| `inserted_transform` | Transform never drops inserted text (#13). |

### Transform and compose (`Commute.lean`)

| Theorem | Claim |
|---|---|
| `transform_compose_fst` | Transforming against `compose b1 b2` gives the same edit as transforming against `b1` and then `b2`, when the composed edit loses ties. |
| `transform_compose_snd` | The other component does the same thing to the text. |

This holds because the character-level model keeps the order of every
insertion and deletion. Revise's run format cannot express "insert, then
delete, at the same position" in one triplet, which is what the touching
triplets in the original #13 were for.

### What does not hold (`Claims.lean`)

Each is a concrete counterexample, checked by evaluation.

| Theorem | Claim |
|---|---|
| `tp2_fails` | **TP2 fails.** On `"b"`, one peer inserts `A` after the `b`, one deletes it, one inserts `C` before it. Transforming `C` around the other two gives `"CA"` one way and `"AC"` the other. This is why peers without a server need `Replica`. |
| `composed_this_fails` | Commuting with compose fails when the composed edit wins ties. |
| `normalized_compose_fails` | Normalizing a composed edit, which keeps its effect on the text, changes how another edit transforms against it. |

### Replica (`Union.lean`, `Restrict.lean`, `Replay.lean`, `Converge.lean`)

| Theorem | Claim |
|---|---|
| `lift_text` | Lifting an edit onto the union string succeeds exactly when the edit applies to the text its author saw, and does the same thing to it. With the view of everything a replica has, this is why the direct path in `Replica` (apply as written) agrees with a replay. |
| `lift_restrict_in`, `lift_restrict_out` | Lifting commutes with discarding the edits outside a set `P`, for edits whose authors saw only edits in `P`. Inserting immediately after the left neighbour, before cells the author could not see, is what makes this exact. |
| `replay_filter` | Restricting the replay of a log to a causally closed set of edits gives the replay of just those edits. |
| `replay_wellFormed` | **Replay never fails**, for a log in which each edit has a new id, saw only earlier edits and a causally closed set of them, and was made against the document of exactly the edits it saw. |
| `converge` | **Convergence.** Messages received in any order give the same id-sorted log, and so the same document. |
| `example_replay`, `example_wellFormed` | The TP2 example above, as a well-formed log, replays to `"CA"`: `C` stays before `A`, where its author typed it relative to the `b`. |

## What is not covered

- **The TypeScript is not verified against the model.** The run-length
  `Subseq` operations, `factor`, `synthesize` and the rest are checked by
  the property tests in `test/`, not here.
- **`normalize` is not modelled,** only shown to matter by example.
- **Checkpoints and rewinding.** The model replays the whole log. That
  replaying from the latest checkpoint gives the same result is tested in
  `test/replica.ts`, not proved.
- **Ids and `parents`.** Ids are natural numbers in log order, and each
  message's `seen` set is given. That Lamport clocks with site tie-breaks
  put every edit after the edits it saw, and that `seen` is rebuilt
  correctly from `parents`, are not proved.
- **Merge quality.** The proofs say that every replica gets the same text
  and that each edit lands where its author put it relative to what they
  saw. They do not rule out interleaving when two people type backward at
  the same place.
- **Selective undo** (`Replica.revert`) and `EditableState` are not
  modelled.
