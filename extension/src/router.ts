/**
 * All routes of spec 4.1, below `/ccm/ctpassstore/`. There are no route guards: `App.vue` draws a page only when the
 * app state and the route's `requires` allow it (`routeView`), and each page checks the rights it needs. Backup and
 * setup are for operators only (spec 12.4).
 */
import { createRouter, createWebHistory, type RouteRecordRaw, type RouterHistory } from 'vue-router';
import { SETUP_PATH, type RouteRequirement } from './app/app-state';
import { BASE_PATH, CALLBACK_PATH } from './config';
import AboutView from './views/AboutView.vue';
import AuthCallbackView from './views/AuthCallbackView.vue';
import ManageView from './views/ManageView.vue';
import NotFoundView from './views/NotFoundView.vue';
import PasswordView from './views/PasswordView.vue';
import BackupView from './backup/BackupView.vue';
import SetupView from './setup/SetupView.vue';
import AccessView from './views/settings/AccessView.vue';
import BackendView from './views/settings/BackendView.vue';
import ClientFormView from './views/settings/ClientFormView.vue';
import RulesView from './views/settings/RulesView.vue';
import SettingsView from './views/settings/SettingsView.vue';
import TextsView from './views/settings/TextsView.vue';

declare module 'vue-router' {
    interface RouteMeta {
        /** Who the page is for (spec 4.1); without it, everyone with access. */
        requires?: RouteRequirement;
        /** The page reads its params once: a new path mounts it afresh (`App.vue`). */
        remount?: boolean;
    }
}

export const routes: RouteRecordRaw[] = [
    { path: '/', component: PasswordView },
    // One record for both, so choosing another person keeps the page (and its loaded members).
    { path: '/manage/:personId?', component: ManageView, meta: { requires: 'admin' } },
    { path: '/settings', component: SettingsView, meta: { requires: 'editor' } },
    { path: '/settings/rules', component: RulesView, meta: { requires: 'editor' } },
    { path: '/settings/texts', component: TextsView, meta: { requires: 'editor' } },
    { path: '/settings/access', component: AccessView, meta: { requires: 'editor' } },
    // `new` is matched first; an id `new` can't be edited here (a client named so is still listed and removable).
    { path: '/settings/access/clients/new', component: ClientFormView, meta: { requires: 'editor' } },
    { path: '/settings/access/clients/:id', component: ClientFormView, meta: { requires: 'editor', remount: true } },
    { path: '/settings/backend', component: BackendView, meta: { requires: 'editor' } },
    { path: '/settings/backup', component: BackupView, meta: { requires: 'operator' } },
    // In `setup-needed` App.vue draws the wizard itself for the operator, on any path; here it is reconnect (E12).
    { path: SETUP_PATH, component: SetupView, meta: { requires: 'operator' } },
    { path: '/about', component: AboutView },
    { path: `/${CALLBACK_PATH}`, component: AuthCallbackView },
    { path: '/:pathMatch(.*)*', component: NotFoundView },
];

export function createAppRouter(history: RouterHistory = createWebHistory(BASE_PATH)) {
    return createRouter({ history, routes });
}
