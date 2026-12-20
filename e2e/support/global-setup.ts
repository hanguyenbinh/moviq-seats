import { resetStack } from './reset';

export default async function globalSetup(): Promise<void> {
  await resetStack();
}
