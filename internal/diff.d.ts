/**
 * Finds what two texts have in common, for the smallest edit between them:
 * by lines, and then by words in the lines which differ. Matching single
 * characters would give a smaller edit still, but between two different words
 * it keeps letters which have nothing to do with each other.
 */
/** A run which both sides have: where it starts in each, and its length. */
export type Match = [start1: number, start2: number, length: number];
/**
 * The runs of characters which stay the same from one text to the other, in
 * order. The rest of the first text was deleted, and the rest of the second
 * inserted.
 */
export declare function matchText(text1: string, text2: string): Match[];
