<template>
  <svg class="app-logo" :class="{ 'is-small': small }" viewBox="0 0 128 128" aria-hidden="true" focusable="false">
    <path class="app-logo__cloud" d="M36 94A20 20 0 0 1 38 54.5A27 27 0 0 1 89 50A22 22 0 0 1 92 94Z" />
    <template v-if="!small">
      <path class="app-logo__glow" d="M46 76Q52 70 60 72" />
      <path class="app-logo__spark" d="M102 18Q103.5 26.5 112 28Q103.5 29.5 102 38Q100.5 29.5 92 28Q100.5 26.5 102 18Z" />
    </template>
  </svg>
</template>

<script setup lang="ts">
// 项目 logo「云朵」（2026-12-06 用户在第五轮里选定 R）：一朵线条云、里面一道淡淡的高光、右上角一颗小星星。
// 只用三种浅蓝，没有底板和外框；小尺寸（small）只保留云朵，线条加粗。
withDefaults(defineProps<{ small?: boolean }>(), { small: false });
</script>
