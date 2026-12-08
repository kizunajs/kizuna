import type { ApiDefinition } from './api-definition.js';
import { permissionNames } from './permissions.js';
import type { RouteDefinition } from './types.js';

/**
 * Who may call one route: the roles it accepts and the permissions it
 * requires, as `resource:verb` names.
 */
export interface RouteAccess {
    /**
     * The roles the route accepts. The caller holds at least one.
     */
    roles?: readonly string[];
    /**
     * The permissions the route requires. The caller holds every one.
     */
    requires?: readonly string[];
}

/**
 * Every role and permission the API's identities declare, in declaration
 * order.
 */
export interface AccessCatalog {
    /**
     * Every role name.
     */
    roles: string[];
    /**
     * Every permission as `resource:verb`. Empty when no roles are built from
     * a permission catalog.
     */
    permissions: string[];
}

/**
 * Returns the roles and permissions the API's identities declare, or
 * `undefined` when none declares roles.
 */
export const accessCatalogOf = (contract: ApiDefinition): AccessCatalog | undefined => {
    const roles = new Set<string>();
    const permissions = new Set<string>();
    for (const scheme of Object.values(contract.securitySchemes ?? {})) {
        if (scheme.roles === undefined) continue;
        for (const name of scheme.roles.names) roles.add(name);
        for (const name of scheme.roles.permissions?.names ?? []) permissions.add(name);
    }
    if (roles.size === 0) return undefined;
    return {
        roles: [...roles],
        permissions: [...permissions],
    };
};

/**
 * Returns the roles a route accepts and the permissions it requires, or
 * `undefined` when any caller its identity accepts may call it.
 */
export const routeAccessOf = (route: RouteDefinition): RouteAccess | undefined => {
    const roles = route.roles !== undefined && route.roles.length > 0 ? [...route.roles] : undefined;
    const requires = permissionNames(route.requires ?? {});
    if (roles === undefined && requires.length === 0) return undefined;
    return {
        ...(roles === undefined ? {} : { roles }),
        ...(requires.length === 0 ? {} : { requires }),
    };
};
