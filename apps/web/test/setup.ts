import { cleanup } from '@testing-library/react';
import { afterEach, expect } from 'vitest';
// 注意：不用 '@testing-library/jest-dom/vitest' 自动入口——其内部 import 的
// 'vitest' 与测试运行时的 expect 不是同一模块实例，注册不生效；
// 手动从 '/matchers' 导入并用运行时 expect.extend 注册才可靠。
import * as jestDomMatchers from '@testing-library/jest-dom/matchers';
// type-only：加载 jest-dom 对 vitest Assertion 接口的类型增强，无运行时副作用
import type {} from '@testing-library/jest-dom/vitest';

expect.extend(jestDomMatchers as never);

// 每个用例结束后清理已渲染的 DOM，避免用例间互相污染
afterEach(() => {
  cleanup();
});
