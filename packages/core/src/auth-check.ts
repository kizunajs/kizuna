import type { z } from 'zod';
import type { RolesOf } from './identity.js';
import type { PathParamName } from './path-params.js';
import type { CatalogOf, RoleNamesOf } from './permissions.js';
import type { RouteDefinition, Routes } from './types.js';

/**
 * The role names an identity accepts, or `never` when it declares none.
 */
type AcceptedRolesOf<Identities, Name extends string> = Name extends keyof Identities
    ? [RoleNamesOf<RolesOf<Identities[Name]>>] extends [never]
        ? never
        : RoleNamesOf<RolesOf<Identities[Name]>>
    : never;

/**
 * The identity names one `auth` value requires.
 */
type NamesIn<Value> = Value extends string
    ? Value
    : Value extends readonly (infer Name extends string)[]
      ? Name
      : Value extends { identity: infer Identity }
        ? Identity extends string
            ? Identity
            : Identity extends readonly (infer Name extends string)[]
              ? Name
              : never
        : never;

type RoleMismatch<Value, Identities> = Value extends { roles: infer Declared }
    ? Exclude<Declared extends readonly (infer Role)[] ? Role : Declared, AcceptedRolesOf<Identities, NamesIn<Value>>> & string
    : never;

/**
 * The verbs every identity on the route declares for one resource.
 */
type VerbsFor<Identities, Names extends string, Resource extends string> =
    CatalogsOf<Identities, Names> extends infer Catalog
        ? Catalog extends Record<string, readonly string[]>
            ? Resource extends keyof Catalog
                ? Catalog[Resource][number]
                : never
            : never
        : never;

type CatalogsOf<Identities, Names extends string> = Names extends keyof Identities ? CatalogOf<RolesOf<Identities[Names]>> : never;

type RequiresMismatch<Value, Identities> = Value extends { requires: infer Declared }
    ? {
          [Resource in keyof Declared & string]: Declared[Resource] extends readonly (infer Verb extends string)[]
              ? Verb extends VerbsFor<Identities, NamesIn<Value>, Resource>
                  ? never
                  : `${Resource}:${Verb}`
              : never;
      }[keyof Declared & string]
    : never;

/**
 * The path params the named identities' guards read.
 */
type GuardParamNamesOf<Identities, Name extends string> = Name extends keyof Identities
    ? Identities[Name] extends { params: infer Schema extends z.ZodType }
        ? keyof z.output<Schema> & string
        : never
    : never;

/**
 * The path params the route's identities read that its path does not carry.
 */
type ParamsMismatch<Route, Identities> = Route extends { auth: infer Value; path: infer Path extends string }
    ? Exclude<GuardParamNamesOf<Identities, NamesIn<Value>>, PathParamName<Path>>
    : never;

/**
 * The route's path, with why it is refused attached, so the editor shows the
 * message on the path itself.
 */
type RefusedPath<Route, Identities> = Route extends { path: infer Path extends string }
    ? Path & {
          kizuna: `auth names an identity whose guard reads the path param "${ParamsMismatch<Route, Identities>}", which this path does not carry`;
      }
    : never;

/**
 * What one route must also satisfy: `unknown` when it is sound, or the
 * offending property resolved to a message.
 */
type RouteMismatchShape<Route, Identities> = [AuthMismatch<Route, Identities>] extends [never]
    ? [ParamsMismatch<Route, Identities>] extends [never]
        ? unknown
        : {
              path: RefusedPath<Route, Identities>;
          }
    : {
          auth: AuthMismatch<Route, Identities>;
      };

/**
 * What is wrong with one route's `auth`, as a message, or `never` when it is
 * sound.
 */
type AuthMismatch<Route, Identities> = Route extends { auth: infer Value }
    ? [RoleMismatch<Value, Identities>] extends [never]
        ? [RequiresMismatch<Value, Identities>] extends [never]
            ? never
            : `kizuna: auth requires "${RequiresMismatch<Value, Identities>}", which no identity on the route declares`
        : `kizuna: auth accepts the role "${RoleMismatch<Value, Identities>}", which no identity on the route declares`
    : 'kizuna: this route needs an `auth`. Name the identity it requires, or `false` for a public route';

type TreeAuthMismatch<Node, Identities> = Node extends RouteDefinition
    ? AuthMismatch<Node, Identities> | ParamsMismatch<Node, Identities>
    : Node extends object
      ? string extends keyof Node
          ? never
          : { [Key in keyof Node]: TreeAuthMismatch<Node[Key], Identities> }[keyof Node]
      : never;

type AuthMismatchShape<Node, Identities> = {
    [Key in keyof Node]: Node[Key] extends RouteDefinition
        ? RouteMismatchShape<Node[Key], Identities>
        : Node[Key] extends Routes
          ? AuthMismatchShape<Node[Key], Identities>
          : unknown;
};

/**
 * Reports routes whose `auth` is missing, names a role or permission its
 * identities do not declare, or names an identity whose guard reads a path param
 * the route's path does not carry. Intersect it with the inferred route tree
 * (`defs: T & AuthCheck<T, Identities>`): a sound tree gives `unknown`, leaving
 * `T` untouched, and anything else resolves the offending `auth` to a message.
 *
 * An instance with no identities has nothing to state, so the check is off.
 */
export type AuthCheck<Tree, Identities> = [Identities] extends [Record<string, never>]
    ? unknown
    : [TreeAuthMismatch<Tree, Identities>] extends [never]
      ? unknown
      : AuthMismatchShape<Tree, Identities>;

/**
 * The {@link AuthCheck} of one route, for `k.route`.
 */
export type RouteAuthCheck<Route, Identities> = [Identities] extends [Record<string, never>]
    ? unknown
    : RouteMismatchShape<Route, Identities>;
