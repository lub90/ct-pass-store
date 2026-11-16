import { describe, expect, it } from 'vitest';
import { CategoryMissingError, CtForbiddenError, MemoryKv, type Permissions } from 'ct-utils';
import { createFakeChurchTools } from 'ct-utils/testing';

const none: Permissions = {
    view: true,
    'view custom category': [],
    'create custom category': false,
    'edit custom category': [],
    'delete custom category': [],
    'view custom data': [],
    'create custom data': [],
    'edit custom data': [],
    'delete custom data': [],
};

// The app tells errors apart with `instanceof` (e.g. a missing category, a refused read). That only works while the
// classes thrown inside ct-utils (its main entry and its testing entry) are the very classes the app imports.
describe('ct-utils errors across the package boundary', () => {
    it('an error thrown inside ct-utils is instanceof the class the app imports', async () => {
        await expect(new MemoryKv().create('missing', 'x')).rejects.toBeInstanceOf(CategoryMissingError);

        const fake = createFakeChurchTools({
            moduleKey: 'm',
            moduleId: 1,
            currentPersonId: 1,
            persons: [{ id: 1, firstName: 'Anna', lastName: 'Admin' }],
            groups: [{ id: 9, name: 'Foreign', memberIds: [] }],
            categories: [],
            values: [],
            permissions: none,
        });
        await expect(fake.group(9)).rejects.toBeInstanceOf(CtForbiddenError);
    });
});
