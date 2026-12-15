/**
 * User-facing error classes, kept free of imports so that any module (including the shared
 * action runner) can recognise them without pulling in services or AI agents.
 */
function named(name: string) {
  return class extends Error {
    constructor(message: string) {
      super(message);
      this.name = name;
    }
  };
}

export class DocumentError extends named("DocumentError") {}
export class CaError extends named("CaError") {}
export class ServiceError extends named("ServiceError") {}
