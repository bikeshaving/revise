import type { Edit } from "../edit.js";
export declare class Keyer {
    nextKey: number;
    keys: Map<number, number>;
    constructor();
    keyAt(i: number): number;
    transform(edit: Edit): void;
}
