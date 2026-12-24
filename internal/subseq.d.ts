export type Subseq = number[];
export declare function measure(subseq: Subseq): {
    length: number;
    includedLength: number;
    excludedLength: number;
};
export declare function pushSegment(subseq: Subseq, length: number, included: boolean): void;
export declare function contains(subseq: Subseq, index: number): boolean;
export declare function clear(subseq: Subseq): Subseq;
export declare function fill(subseq: Subseq): Subseq;
export declare function complement(subseq: Subseq): Subseq;
/**
 * The segments of a subseq as [length, included] pairs, in order. Unlike
 * the subseq itself, this never starts with an empty excluded segment.
 */
export declare function segments(subseq: Subseq): Array<[number, boolean]>;
export declare function align(subseq1: Subseq, subseq2: Subseq): Array<[number, boolean, boolean]>;
export declare function union(subseq1: Subseq, subseq2: Subseq): Subseq;
export declare function intersection(subseq1: Subseq, subseq2: Subseq): Subseq;
export declare function difference(subseq1: Subseq, subseq2: Subseq): Subseq;
export declare function shrink(subseq1: Subseq, subseq2: Subseq): Subseq;
export declare function expand(subseq1: Subseq, subseq2: Subseq): Subseq;
export declare function interleave(subseq1: Subseq, subseq2: Subseq): [Subseq, Subseq];
/**
 * Returns a subseq over subseq1's coordinate space, marking included
 * segments that are strictly interior to subseq2's inclusion runs.
 *
 * An included segment at excluded-offset P is marked when 0 < P < totalExcluded
 * and some inclusion run [S, E) in subseq2 satisfies S < P < E.
 */
export declare function mask(subseq1: Subseq, subseq2: Subseq): Subseq;
