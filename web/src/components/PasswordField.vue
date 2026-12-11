<template>
  <label class="field" :class="{ 'field--wide': wide }">
    <span class="field__label">{{ label }}</span>
    <span class="password-entry">
      <input
        v-model="model"
        :type="visible ? 'text' : 'password'"
        :autocomplete="autocomplete"
        :placeholder="placeholder"
        :disabled="disabled"
        :required="required"
        @keydown="updateCaps"
        @keyup="updateCaps"
        @blur="clearCaps"
      />
      <button
        class="password-entry__toggle"
        type="button"
        :aria-label="visible ? '隐藏密码' : '显示密码'"
        :aria-pressed="visible ? 'true' : 'false'"
        :disabled="disabled"
        @click="visible = !visible"
      >
        {{ visible ? "隐藏" : "显示" }}
      </button>
    </span>
  </label>
</template>

<script setup lang="ts">
import { onBeforeUnmount, ref } from "vue";
import { notify, type NoticeHandle } from "../notifications";

withDefaults(
  defineProps<{
    label?: string;
    autocomplete?: string;
    placeholder?: string;
    wide?: boolean;
    disabled?: boolean;
    required?: boolean;
  }>(),
  {
    label: "密码",
    autocomplete: "current-password",
    placeholder: "",
    wide: true,
    disabled: false,
    required: false,
  },
);

const model = defineModel<string>({ required: true });
const visible = ref(false);
const capsLock = ref(false);
let capsNotice: NoticeHandle | undefined;

function clearCaps(): void {
  capsLock.value = false;
  capsNotice?.dismiss();
  capsNotice = undefined;
}

function updateCaps(event: KeyboardEvent): void {
  const next = event.getModifierState("CapsLock");
  if (next && !capsLock.value) {
    capsNotice = notify("大写锁定已开启", "warning");
  } else if (!next && capsLock.value) {
    capsNotice?.dismiss();
    capsNotice = undefined;
  }
  capsLock.value = next;
}

onBeforeUnmount(clearCaps);
</script>
