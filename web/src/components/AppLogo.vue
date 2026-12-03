<template>
  <svg class="app-logo" :class="{ 'is-small': small }" viewBox="0 0 128 128" aria-hidden="true" focusable="false">
    <path class="app-logo__speed" :d="small ? 'M14 54H30M8 70H30' : 'M16 50H30M8 64H30M18 78H30'" />
    <g transform="rotate(-10 79 64)">
      <rect class="app-logo__body" x="42" y="38" width="74" height="52" rx="12" />
      <path class="app-logo__flap" d="M50 48 79 68 108 48" />
    </g>
  </svg>
</template>

<script setup lang="ts">
withDefaults(defineProps<{ small?: boolean }>(), { small: false });
</script>
