import type { Express, NextFunction, Request, Response } from 'express';

/**
 * A route that throws after an `await` reaches the error handler.
 *
 * Express 4 calls a handler and looks only for a synchronous throw. An async
 * handler that rejects (a save that storage refused as stale, say) left the
 * request hanging with no answer at all. This hands the rejection to `next`,
 * as Express 5 does, so the error handler answers it: a `StoreConflict` as
 * a 409 the page can act on, anything else as before.
 *
 * Patched on the one layer class every router of this Express shares, found
 * through the app's own stack rather than through a private import path.
 */

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;
type LayerClass = { prototype: { handle: Handler; handle_request: (req: Request, res: Response, next: NextFunction) => void } };

const patched = new WeakSet<object>();

export function routeAsyncErrors(app: Express): void {
  const stack = (app as unknown as { _router?: { stack?: object[] } })._router?.stack;
  const Layer = stack?.[0]?.constructor as LayerClass | undefined;
  if (!Layer || patched.has(Layer)) return;
  patched.add(Layer);
  Layer.prototype.handle_request = function handle(this: { handle: Handler }, req: Request, res: Response, next: NextFunction): void {
    const fn = this.handle;
    // An error handler, which Express calls through another path.
    if (fn.length > 3) {
      next();
      return;
    }
    try {
      const out = fn(req, res, next) as { then?: unknown } | undefined;
      if (out && typeof out.then === 'function') {
        (out as Promise<unknown>).then(undefined, (err: unknown) => next(err ?? new Error('The request failed.')));
      }
    } catch (err) {
      next(err);
    }
  };
}
