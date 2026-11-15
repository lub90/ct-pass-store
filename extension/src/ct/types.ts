/** The rights of the current person on the extension's module (`GET /permissions/global` → `data[<key>]`). */
export interface Permissions {
    view: boolean;
    'create custom category': boolean;
    /** The following are lists of category IDs. Missing rights are `[]`, never missing keys. */
    'view custom category': number[];
    'edit custom category': number[];
    'delete custom category': number[];
    'view custom data': number[];
    'create custom data': number[];
    'edit custom data': number[];
    'delete custom data': number[];
}

export interface CtWhoAmI {
    id: number;
    firstName: string;
    lastName: string;
}

export interface CtCategory {
    id: number;
    name: string;
    shorty: string;
}

/** `value` is a JSON string; parsing and validating it is the store layer's job. */
export interface CtValue {
    id: number;
    dataCategoryId: number;
    value: string;
}

export interface CtGroup {
    id: number;
    name: string;
    memberCount: number;
}

/** The rights catalog of this instance: `"<module key>:<right key>"` → `authId` (never hard-coded, they differ per instance). */
export type PermissionCatalog = Map<string, number>;

/** One entry of `POST /permissions/bulk`. `dataId` are category IDs for rights on categories; omit it for boolean rights. */
export interface PermissionChange {
    domainType: 'person' | 'group_role';
    domainId: number;
    /** `save` adds, `replace` sets the whole selection (`[]` removes it), `delete` removes the given selections (or all). */
    operation: 'save' | 'replace' | 'delete';
    authId: number;
    dataId?: number[];
}

/** One right of a person and where it comes from (`origins[].type`: `person`, `groupRole`, `superAdmin`, …). */
export interface OriginEntry {
    module: string;
    auth: string;
    authId: number;
    originTypes: string[];
}

/** A person who holds a right, and the origin types of it. */
export interface Holder {
    personId: number;
    originTypes: string[];
}
