import PocketBase from 'pocketbase';
import { pb } from '../../../db/pocketbase';

/**
 * The signed-in admin changes their own password. The current one is checked first on a separate
 * client (the page's session is untouched by a wrong guess). PocketBase then signs that account out
 * everywhere (its token key changes), so this device signs in again with the new password.
 */
export async function changeOwnPassword(
  id: string, username: string, current: string, password: string,
  signIn: (username: string, password: string) => Promise<unknown>,
) {
  const check = new PocketBase(pb.baseURL);
  check.autoCancellation(false);
  try {
    await check.collection('users').authWithPassword(username, current);
  } catch {
    throw new Error('The current password is wrong. Nothing was changed.');
  } finally {
    check.authStore.clear();
  }
  await pb.collection('users').update(id, { password, passwordConfirm: password, oldPassword: current });
  await signIn(username, password);
}
