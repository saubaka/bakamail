<template>
  <div class="admin-skeleton" :class="`admin-skeleton--${variant}`" role="status" aria-live="polite">
    <span class="sr-only">{{ label }}</span>
    <div v-if="variant === 'fields'" :class="gridClass" aria-hidden="true">
      <span v-for="n in count" :key="n" class="admin-skeleton__field"><i class="admin-skeleton__bar admin-skeleton__bar--label"></i><i class="admin-skeleton__box"></i></span>
    </div>
    <template v-else-if="variant === 'rows'">
      <i v-for="n in count" :key="n" class="admin-skeleton__row" aria-hidden="true"></i>
    </template>
    <i v-else-if="variant === 'block'" class="admin-skeleton__block" :style="{ height }" aria-hidden="true"></i>
    <template v-else>
      <i v-for="n in count" :key="n" class="admin-skeleton__bar" :style="{ width: LINE_WIDTHS[(n - 1) % LINE_WIDTHS.length] }" aria-hidden="true"></i>
    </template>
  </div>
</template>

<script setup lang="ts">
// 首次读取时的占位：只占住内容大致的高度，不写“未读取”“正在刷新…”这类之后会变的字；
// 读屏软件仍会读到 label
withDefaults(defineProps<{
  label: string;
  variant?: "lines" | "fields" | "rows" | "block";
  count?: number;
  gridClass?: string;
  height?: string;
}>(), { variant: "lines", count: 3, gridClass: "admin-form-grid", height: "160px" });
const LINE_WIDTHS = ["92%", "76%", "58%", "84%"];
</script>
