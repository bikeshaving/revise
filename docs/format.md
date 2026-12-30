# The message format, version 1

A binary format for the messages that copies of a document send each other
(`StateMessage` in `@b9g/revise/state.js`). `@b9g/revise/format.js`
implements it. This document is enough to write another implementation.

## Streams

A stream is one byte, the version (`0x01`), followed by items. Each item is
either a **message** or a **record**, and each is self-delimiting, so a
stream can be appended to and read one item at a time.

Each item is encoded against the **context**: everything the items before it
said. A stream must therefore be read whole and in order: over one
connection, or from a file that is only appended to. Each connection starts
a new stream in each direction. Messages that may arrive in any order, or
may be lost, should each be sent as a stream of their own.

## Files

A document's history saved as a file is a signature followed by one stream.
The file's name ends in `.edits`: the history of `essay.md` is
`essay.md.edits`. The signature is these ten bytes:

```
ED 45 44 49 54 53 0D 0A 00 0A
    E  D  I  T  S \r \n \0 \n
```

- `ED` followed by `E` is never valid UTF-8, so the file can't pass for text.
  No version of the format will be `0xED`, so the first byte tells a file from
  a bare stream.
- The line endings show whether a tool has converted them, which damages the
  file.
- The zero byte makes Git treat the file as binary.

The signature is written once, at the start of the file. It isn't part of the
stream: it doesn't change the context, and checkpoints don't cover it.
Connections, and messages stored one by one, don't use it.

A reader of files must also accept a bare stream, which starts with its
version. If the first byte is `0xED` and the rest of the signature doesn't
match, the file is damaged, and the reader must reject it.

## Primitives

- **uint**: LEB128. Seven bits a byte, low bits first; the high bit of a
  byte is set when another byte follows. At most 8 bytes and at most
  2^53 − 1.
- **int**: a signed number. The first byte is `[more][sign][6 bits]`: the
  low six bits of the magnitude, the sign (set for negative), and whether
  more follows. If it does, the rest of the magnitude (the magnitude divided
  by 64) follows as a uint. The magnitude is at most 2^53 − 1.
- **text**: a uint byte length, then the text in WTF-8. WTF-8 is UTF-8 that
  can also hold a lone surrogate, encoded as if it were a code point, so any
  JavaScript string survives. A surrogate pair is always one 4-byte
  sequence, never two halves. Overlong encodings are invalid.

Positions and lengths in edits count UTF-16 code units, as `Edit` does.
Lengths of text in the format count bytes.

## The context

The context holds:

- **The copy table:** every copy the stream has named, in order of first
  naming. For each copy it holds:
  - **clock:** the clock of its last message, or 0 if it has sent none.
  - **named:** the highest clock of its edits that any message has
    mentioned (as an id, a parent or a reverted edit), or 0.
  - **caret** and **length:** after its last message, if that message was an
    edit. The caret is just after the edit's last change, and the length is
    the document's length after the edit. Both are unknown after a revert,
    and before the copy's first edit.
  - **author** and **source:** set by AUTHOR and SOURCE records, or unknown.
- **previous:** the copy of the last message.
- **time:** set by a TIME record, or unknown.

When a message has been read whole, the context takes it in:

- the copy's clock becomes the message's clock;
- `named` rises to cover every id the message mentions, including its own;
- the caret and length are updated, or become unknown for a revert;
- previous becomes the message's copy.

Ids within a message are read against `named` as it stood *before* the
message.

A **copy reference** is a uint k. When k > 0 it means the k-th copy in the
table. When k = 0 it is followed by a text naming a new copy, which joins the
end of the table. Naming a copy that is already in the table is an error.

## Clocks

A message's clock is never written. It is one more than the highest clock
among its parents, or 1 if it has no parents. `EditableState` makes every
message this way, and refuses messages that break the rule. A copy that
could pick any clock could push every copy's clock to the limit.

## Ids

A list of ids is written as runs, each run being consecutive clocks from one
copy:

```
uint   number of runs
per run:
  copy reference
  int    named − start      (named: that copy's, before this message)
  uint   count − 1
```

Every clock must be at least 1.

## Items

Each item starts with a header byte:

| Header      | Item                                       |
|-------------|--------------------------------------------|
| `1nnnnnnn`  | Keystroke: n + 1 bytes of text inserted    |
| `010nnnnn`  | Keystroke: n + 1 bytes of text deleted     |
| `011kkkkk`  | Record of kind k                           |
| `00ffffff`  | Any other message, with flags `ffffff`     |

### Keystrokes

A keystroke is a message from the previous message's copy, which must have
sent an edit last. Its only parent is that copy's last message. It changes
one place, and it is made on a document of the length that copy had after
its last edit.

- `1nnnnnnn` is followed by n + 1 bytes of WTF-8 text, inserted at the
  caret: `[caret, "", text, length]`.
- `010nnnnn` is followed by n + 1 bytes of WTF-8 text, the text deleted
  just before the caret: `[caret − text.length, text, "", length]`, where
  `text.length` is in UTF-16 code units.

### General messages

The flags:

| Bit    | Flag   | Meaning                                                    |
|--------|--------|------------------------------------------------------------|
| `0x01` | REVERT | A revert rather than an edit                               |
| `0x02` | SITE   | From the previous message's copy                           |
| `0x04` | OWN    | The only parent is that copy's last message                |
| `0x08` | AT     | Edit only: the first change is at the copy's caret         |
| `0x10` | LENGTH | Edit only: the document's length is the copy's last length |
| `0x20` |        | Must be clear                                              |

These fields follow, in order:

1. **The copy**, as a copy reference, unless SITE is set.
2. **The parents**, as ids, unless OWN is set. OWN needs a copy that has
   sent a message.
3. For a revert, **the reverted edits**, as ids.
4. For an edit:
   - **The number of changes**, as a uint.
   - **Each change:**
     - its position:
       - for the first change, omitted if AT is set. Otherwise it is an int
         offset from the caret if the caret is known, or a uint if not;
       - for each later change, a uint: the position, less the end of the
         previous change's deletion, less 1;
     - the deleted text, as a text;
     - the inserted text, as a text.
   - **The document's length** before the edit, unless LENGTH is set. It is
     an int offset from the copy's last length if that is known, or else a
     uint: the length less the end of the last deletion.

   AT needs at least one change and a known caret; LENGTH needs a known
   length. The parts must make a valid `Edit`.

### Records

A record is followed by a uint payload length, then the payload. Readers
skip records of kinds they don't know. A record of a known kind must use
exactly its payload.

Most records say something about the messages after them, and the decoder
passes what they say on as fields of those messages. Checkpoints stand on
their own.

- **TIME (k = 0):** sets the stream's time, in milliseconds since 1970. The
  payload is:
  - empty, which makes the time unknown;
  - an int offset from the current time, if the time is known;
  - a uint, if it is not.

  Every message after it gets this value as `time`, until the next TIME
  record.
- **AUTHOR (k = 1):** sets a copy's author. The payload is a copy reference,
  then the author as a text, or nothing, which makes the author unknown.
  Every later message from that copy gets this value as `author`.
- **PADDING (k = 2):** reserved for padding, such as making sealed chunks
  the same size. Readers skip it.
- **PRESENCE (k = 3):** where a copy's caret or selection is, to show to
  others. It is sent but not kept: a stored history has none. The payload is:
  - the copy whose selection it is, as a copy reference;
  - a sequence number, as a uint, greater than that of every earlier
    presence from the copy;
  - the latest edits the copy had seen, as ids, which say what document the
    selection's indexes are for;
  - a uint: 0 for no selection, which is all a copy that has left has, or 1,
    2 or 3 for a selection with no direction, a forward one or a backward one;
  - if it is not 0, the start of the selection, then its length, as uints;
  - the author as a text, or nothing if it is not given.

  A presence leaves the context as it was. A new copy that it names does not
  join the copy table, and has a `named` of 0 within it.

  A copy's edits move its selection too, to just after the last change of the
  edit. An encoder need not send a presence that says only that.
- **SOURCE (k = 4):** sets how a copy's edits came about, such as `type`,
  `paste`, `drop`, `cut`, `compose` (an IME) or `replace`
  (autocorrect). The payload is laid out as AUTHOR's, and every later
  message from that copy gets this value as `source`.
- **CHECKPOINT (k = 5):** a signed statement of what the history held at a
  time (see Checkpoints, below). The payload is:
  - the document's id, as a text;
  - the number of messages it covers, from the start of the history, as a
    uint;
  - the time by the signer's clock, in milliseconds since 1970, as a uint;
  - the hash, the public key and the signature, each as a uint byte length
    followed by the bytes.

  A checkpoint comes after the messages it covers, though not necessarily
  right after them.

Time, author and source are claims made by whoever sent the message, and
nothing checks them. Checkpoints are what a server vouches for.

Kinds 6 to 31 are reserved for later versions. They must leave alone the
parts of the context described here, as PRESENCE does: a reader that skips one
has to read the rest of the stream the same way. In particular, a copy that
one of them names does not join the copy table.

### Extending the format

Records never change what a document says. A reader that skips every
record it doesn't know builds the same document as one that knows them
all. So metadata, such as times, authors, padding and presence, can be
added as new record kinds without a new version byte.

Anything that changes the document, such as suggestions, accepting them,
or moving text, needs the spare flag `0x20` of a general message. Readers of
version 1 reject that flag, so they fail instead of building a different
document. A later version will say that the flag is followed by a uint
kind.

## Checkpoints

A checkpoint chains the history's messages, in the order the history keeps
them, and the signer signs the result. Here `‖` joins bytes, a string
stands for its UTF-8 bytes, `u32` and `u64` are big-endian unsigned
integers, and `str(s)` is `u32(length of s in UTF-8 bytes) ‖ s`.

- The chain starts at `h₀ = SHA-256("revise/history/1" ‖ str(document))`.
- Each checkpoint takes the hash of the one before it (or `h₀`) and adds the
  messages it covers that the one before did not:
  `h = SHA-256(h_previous ‖ u32(len m₁) ‖ m₁ ‖ u32(len m₂) ‖ m₂ ‖ …)`.
  Each `mᵢ` is the message encoded as a stream of its own, which is its one
  canonical encoding, including the records it needs for its time, author
  and source.
- Those are the only fields a checkpoint of this kind ever covers. If a later
  version gives messages another field, `mᵢ` leaves it out, and a new record
  kind vouches for it. So a reader that skips records it doesn't know still
  comes to the same hash, and never takes an honest history for a changed
  one. It also means that a good checkpoint says nothing about records of
  unknown kinds.
- The signature is ECDSA on P-256 with SHA-256, in the 64-byte form
  `r ‖ s`, over:
  `"revise/checkpoint/1" ‖ str(document) ‖ u64(count) ‖ u64(time) ‖ h`.
  The key is the 65-byte uncompressed public key.

The history of a document should hold all of its text. It starts from an empty
document, and any text to begin with is its first message; otherwise the
checkpoints say nothing about that text. A document that is reset to other
text is a new document, with an id and a history of its own, since the clocks
of its messages start again.

To check a history, recompute the chain at each checkpoint, check that the
count matches the messages so far, check each signature, and check that
the times never go back. Whether to trust the key is up to the reader. A
signer using another algorithm would use a new record kind.

## Encoding

To encode a message, an encoder:

1. writes an AUTHOR record if the message's author differs from its copy's
   author in the context;
2. then a SOURCE record if the message's source differs from its copy's;
3. then a TIME record if the message's time differs from the stream's;
4. then the message:
   - as a keystroke, if it fits one;
   - otherwise as a general message, setting every flag that applies.

Fitting a keystroke means:

- it is from the previous message's copy, with only that copy's last
  message as its parent;
- it has a single change that inserts or deletes at the caret, with nothing
  else;
- its length is the copy's last length;
- its text takes at most 128 bytes (insertion) or 32 bytes (deletion).

This makes the encoding of a message in a given context unique. A message
encoded as a stream of its own therefore has exactly one encoding, which is
what to hash or sign. Decoders accept some other encodings, such as a
general message that could have been a keystroke. To compare or verify,
encode again.

## Sizes

Typing comes to about 2 to 2.6 bytes a keystroke as a stream (one byte of
header and the text), against about 90 bytes as JSON. With a time in
milliseconds on every keystroke, a TIME record of about 4 bytes goes before
each one, for about 6 bytes a keystroke (2.5 compressed). A keystroke
encoded alone, as a stream of its own, takes about 29 bytes.
