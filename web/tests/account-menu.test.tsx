// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import type { User } from 'firebase/auth';
import { AccountMenu } from '../src/AccountMenu';
import { translator } from '../src/i18n';
const user = { displayName: 'Juno', email: 'test@example.com', photoURL: null } as User;
function setup(overrides: Partial<ComponentProps<typeof AccountMenu>> = {}) {
  const onTheme = vi.fn(),
    onLogout = vi.fn(),
    onTutorial = vi.fn();
  render(
    <AccountMenu
      user={user}
      lang="ko"
      theme="dark"
      t={translator('ko')}
      busy={false}
      tutorialDisabled={false}
      onLang={vi.fn()}
      onTheme={onTheme}
      onLogin={vi.fn()}
      onLogout={onLogout}
      onTutorial={onTutorial}
      {...overrides}
    />,
  );
  return { onTheme, onLogout, onTutorial };
}
beforeEach(cleanup);
describe('account settings popover', () => {
  it('keeps language, theme and logout inside the avatar menu', () => {
    setup();
    expect(screen.queryByRole('button', { name: '로그아웃' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '계정' }));
    expect(screen.getByRole('button', { name: '한국어' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '다크' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeTruthy();
  });
  it('changes theme without signing out', () => {
    const { onTheme, onLogout } = setup();
    fireEvent.click(screen.getByRole('button', { name: '계정' }));
    fireEvent.click(screen.getByRole('button', { name: '라이트' }));
    expect(onTheme).toHaveBeenCalledWith('light');
    expect(onLogout).not.toHaveBeenCalled();
  });
  it.each([user, null])('offers tutorial and support with or without an account', (account) => {
    const { onTutorial } = setup({ user: account, busy: !account });
    expect(screen.queryByRole('button', { name: '튜토리얼' })).toBeNull();
    expect(screen.queryByRole('link', { name: /문의하기/ })).toBeNull();
    const trigger = screen.getByRole('button', { name: '계정' });
    fireEvent.click(trigger);
    const menu = within(screen.getByRole('dialog', { name: '계정' }));
    const contact = menu.getByRole('link', { name: /문의하기/ });
    expect(contact.getAttribute('href')).toBe('mailto:juno980220@naver.com');
    expect(within(contact).getByText('juno980220@naver.com')).toBeTruthy();
    fireEvent.click(menu.getByRole('button', { name: '튜토리얼' }));
    expect(onTutorial).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
  it('disables tutorial independently of the contact link', () => {
    setup({ tutorialDisabled: true });
    fireEvent.click(screen.getByRole('button', { name: '계정' }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '튜토리얼' }).disabled).toBe(true);
    expect(screen.getByRole('link', { name: /문의하기/ })).toBeTruthy();
  });
  it('closes on Escape and outside click', () => {
    setup();
    const trigger = screen.getByRole('button', { name: '계정' });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
