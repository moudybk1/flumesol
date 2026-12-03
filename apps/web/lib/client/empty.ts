// Stands in for Node's `fs` in the browser bundle. Anchor's browser build keeps
// a `require("fs")` inside its keypair-file wallet, a path the app never takes.
export {};
