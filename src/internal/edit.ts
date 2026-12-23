// The modules here import Edit from this one, not from "../edit.js": libuild
// takes "./edit.js" for the public module of that name and leaves it as an
// import, so that the CommonJS build has one Edit class, not one per module.
export {Edit} from "../edit.js";
