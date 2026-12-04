<template>
  <a v-if="href" v-press-feedback class="bakaid-button" :href="href" :aria-busy="busy" :aria-disabled="disabled || busy" @click="guard">
    <svg class="bakaid-button__mark" viewBox="6 5 54 54" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true">
      <path d="M33 11A22 22 0 1 0 53 41 17.5 17.5 0 0 1 33 11Z" stroke-width="4.5" />
      <path d="M47 9C47.9 14.8 50.2 17.1 56 18 50.2 18.9 47.9 21.2 47 27 46.1 21.2 43.8 18.9 38 18 43.8 17.1 46.1 14.8 47 9Z" fill="currentColor" stroke-width="3.5" />
    </svg>
    <span>{{ busy ? busyLabel : label }}</span>
  </a>
  <button v-else v-press-feedback class="bakaid-button" type="button" :disabled="disabled || busy" :aria-busy="busy" @click="emit('click')">
    <svg class="bakaid-button__mark" viewBox="6 5 54 54" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true">
      <path d="M33 11A22 22 0 1 0 53 41 17.5 17.5 0 0 1 33 11Z" stroke-width="4.5" />
      <path d="M47 9C47.9 14.8 50.2 17.1 56 18 50.2 18.9 47.9 21.2 47 27 46.1 21.2 43.8 18.9 38 18 43.8 17.1 46.1 14.8 47 9Z" fill="currentColor" stroke-width="3.5" />
    </svg>
    <span>{{ busy ? busyLabel : label }}</span>
  </button>
</template>

<script setup lang="ts">
// 「使用 Baka ID 登录」按钮：按 Baka ID 的按钮规范（白色样式，与其他登录方式并列；图标与文字不改动），
// 颜色只用本站的主题令牌。给了 href 时是整页跳转的链接，否则是按钮，由页面处理点击。
const props = withDefaults(defineProps<{ href?: string; label?: string; busyLabel?: string; busy?: boolean; disabled?: boolean }>(), {
  href: "", label: "使用 Baka ID 登录", busyLabel: "正在前往 Baka ID…", busy: false, disabled: false,
});
const emit = defineEmits<{ click: [] }>();

function guard(event: MouseEvent): void {
  if (props.disabled || props.busy) event.preventDefault();
}
</script>

<style scoped>
.bakaid-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 0 20px;
  border: 0;
  border-radius: var(--r-pill);
  background: var(--surface);
  box-shadow: inset 0 0 0 1px var(--line-2);
  color: var(--ink);
  font: inherit;
  font-size: 15px;
  font-weight: 600;
  line-height: 1;
  text-decoration: none;
  cursor: pointer;
  transition: background-color var(--t-std) var(--ease), box-shadow var(--t-std) var(--ease);
}
.bakaid-button:hover { background: var(--surface-2); }
.bakaid-button:focus-visible { outline: 2px solid var(--blue-400); outline-offset: 2px; }
.bakaid-button:disabled, .bakaid-button[aria-disabled="true"] { opacity: .6; cursor: not-allowed; }
.bakaid-button__mark { flex: 0 0 auto; width: 22px; height: 22px; }
@media (prefers-reduced-motion: reduce) { .bakaid-button { transition: none; } }
</style>
