<script setup lang="ts">
import { RouterView } from 'vue-router'
import TestAccess from './components/TestAccess.vue'

const isLocalTest = import.meta.env.MODE === 'prueba'
</script>

<template>
  <TestAccess v-if="isLocalTest">
    <RouterView />
  </TestAccess>
  <RouterView v-else />
</template>
