<script setup lang="ts">
/**
 * Step 4 „Schlüssel“ (wizard spec 5, W6, W7): generates the key pair in the browser, offers both PEM files for download
 * and shows the private key's password once. The checkbox needs the private key's download first, and only after the
 * checkbox is the public key written to `encryptionSettings`; a key that exists by then (another tab) is kept and this pair is dropped (W7).
 *
 * The pair and the password live only in this page's memory: never in the wizard session, never in any storage, and
 * dropped when the page is left or the key is written. Downloads are Blobs behind an object URL, revoked after use.
 */
import { onBeforeUnmount, ref, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';
import { useServices } from '../../app/services';
import { CtForbiddenError } from 'ct-utils';
import { generateKeyPair, KeyGenerationUnavailableError, PublicKeyExistsError, writePublicKey, type GeneratedKeyPair } from '../../crypto/keypair';
import { Banner, SecretField, StatusLine } from 'ct-extension-utils';
import type { SetupContext } from '@/setup/facts';

const props = defineProps<{ context: SetupContext; recheck: () => Promise<boolean> }>();
const emit = defineEmits<{ done: [] }>();
const { t } = useI18n();
const services = useServices();

const PUBLIC_FILE = 'ctpassstore-public-key.pem';
const PRIVATE_FILE = 'ctpassstore-private-key.pem';

const pair = shallowRef<GeneratedKeyPair | null>(null);
const generating = ref(false);
const writing = ref(false);
/** The private key of the current pair was handed to the browser; without it the stored passwords are lost for good. */
const downloaded = ref(false);
const stored = ref(false);
const reasonId = useId();
/** Another tab wrote a key meanwhile: it stays, and the files downloaded here belong to no stored key. */
const keptOther = ref(false);
/** This page's key is stored too, next to the other one: nobody has chosen yet, so its files must stay. */
const ownStored = ref(false);
const error = ref<string | null>(null);
let alive = true;
onBeforeUnmount(() => {
    alive = false;
    pair.value = null;
});

async function generate(): Promise<void> {
    if (generating.value) return;
    generating.value = true;
    error.value = null;
    downloaded.value = false;
    stored.value = false;
    pair.value = null;
    try {
        const generated = await generateKeyPair();
        if (alive) pair.value = generated;
    } catch (e) {
        if (alive) error.value = e instanceof KeyGenerationUnavailableError ? t('setup.key.unavailable') : t('setup.failed');
    } finally {
        if (alive) generating.value = false;
    }
}

function download(name: string, text: string): void {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/x-pem-file' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    // After the click has handed the file to the browser.
    setTimeout(() => URL.revokeObjectURL(url), 0);
}

function downloadPrivate(): void {
    if (!pair.value) return;
    download(PRIVATE_FILE, pair.value.encryptedPrivateKeyPem);
    downloaded.value = true;
}

async function write(): Promise<void> {
    const current = pair.value;
    if (!current || !downloaded.value || !stored.value || writing.value) return;
    writing.value = true;
    error.value = null;
    try {
        if (!(await props.recheck())) return;
        const { ct } = services;
        const category = (await ct.categories(props.context.moduleId)).find((c) => c.name === 'encryptionSettings');
        if (!category) throw new Error('encryptionSettings is missing');
        try {
            await writePublicKey(ct, props.context.moduleId, category.id, current.publicKeyPem);
        } catch (e) {
            // Another tab wrote a key meanwhile: it stays (W7); this pair is never used.
            if (!(e instanceof PublicKeyExistsError)) throw e;
            pair.value = null;
            ownStored.value = e.ownStored;
            keptOther.value = true;
            return;
        }
        pair.value = null;
        emit('done');
    } catch (e) {
        if (alive) error.value = e instanceof CtForbiddenError ? t('setup.forbidden') : t('setup.failed');
    } finally {
        if (alive) writing.value = false;
    }
}
</script>

<template>
    <p>{{ t('setup.key.intro') }}</p>
    <StatusLine
        v-if="generating"
        kind="loading"
        :text="t('setup.key.generating')"
    />
    <template v-if="pair">
        <div class="ceu-form-actions">
            <button
                type="button"
                class="ceu-btn"
                @click="download(PUBLIC_FILE, pair.publicKeyPem)"
            >
                {{ t('setup.key.downloadPublic') }}
            </button>
            <button
                type="button"
                class="ceu-btn ceu-btn--primary"
                @click="downloadPrivate"
            >
                {{ t('setup.key.downloadPrivate') }}
            </button>
        </div>
        <SecretField
            class="cps-setup__password"
            :label="t('setup.key.password')"
            :value="pair.password"
            :copy-label="t('setup.key.copy')"
            :copied-label="t('setup.key.copied')"
            :help="t('setup.key.passwordOnce')"
            readonly
            revealed
            mono
        />
        <Banner kind="warning">
            <p>{{ t('setup.key.separate') }}</p>
        </Banner>
        <label class="cps-setup__confirm">
            <input
                v-model="stored"
                type="checkbox"
                :disabled="!downloaded"
                :aria-describedby="downloaded ? undefined : reasonId"
            >
            <span>{{ t('setup.key.confirm') }}</span>
        </label>
        <p
            v-if="!downloaded"
            :id="reasonId"
        >
            {{ t('setup.key.downloadFirst') }}
        </p>
    </template>
    <Banner
        v-if="error"
        kind="error"
    >
        <p>{{ error }}</p>
    </Banner>
    <Banner
        v-if="keptOther"
        :kind="ownStored ? 'warning' : 'info'"
    >
        <p>{{ t(ownStored ? 'setup.key.keptBoth' : 'setup.key.keptOther') }}</p>
    </Banner>
    <div class="ceu-form-actions">
        <button
            v-if="keptOther"
            type="button"
            class="ceu-btn ceu-btn--primary"
            @click="emit('done')"
        >
            {{ t('setup.next') }}
        </button>
        <button
            v-else-if="!pair"
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="generating"
            @click="generate"
        >
            {{ t('setup.key.generate') }}
        </button>
        <button
            v-else
            type="button"
            class="ceu-btn ceu-btn--primary"
            :disabled="!downloaded || !stored || writing"
            @click="write"
        >
            {{ t('setup.next') }}
        </button>
    </div>
</template>

<style scoped>
.cps-setup__confirm {
    display: flex;
    align-items: flex-start;
    gap: var(--ceu-space-2);
}
</style>
