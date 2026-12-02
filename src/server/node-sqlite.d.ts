declare module 'node:sqlite' {
  interface DatabaseSync {
    serialize(dbName?: string): Uint8Array;
    deserialize(data: NodeJS.ArrayBufferView, options?: { dbName?: string }): void;
  }
}
