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
  - **author:** set by an AUTHOR record, or unknown.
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

A record is followed by a uint payload length, then the payload. A record
says something about the messages after it, and the decoder passes what it
says on as fields of those messages. Readers skip records of kinds they
don't know. A record of a known kind must use exactly its payload.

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

Time and author are claims made by whoever sent the message; nothing checks
them. A server can overwrite them with what it knows, such as the time it
received the message.

Kinds 2 to 31 are reserved for later versions. Old readers can skip them, so
they can be added without a new version byte.

## Encoding

To encode a message, an encoder:

1. writes an AUTHOR record if the message's author differs from its copy's
   author in the context;
2. then writes a TIME record if the message's time differs from the
   stream's time;
3. then writes the message:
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

Typing comes to about 2.2 to 2.6 bytes a keystroke as a stream (one byte
of header and the text), against about 90 bytes as JSON. A keystroke
encoded alone, as a stream of its own, takes about 29 bytes.
