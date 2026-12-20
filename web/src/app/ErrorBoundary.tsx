import { Component, type ErrorInfo, type ReactNode } from 'react';
import { withTranslation, type WithTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

interface State {
  failed: boolean;
}

/** Last line of defence: a render error in a page shows a localized fallback (reload or home) instead of a blank screen. */
class Boundary extends Component<WithTranslation & { children: ReactNode }, State> {
  state: State = { failed: false };

  static getDerivedStateFromError(): State {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    const { t } = this.props;
    return (
      <section role="alert" className="error-fallback">
        <h1>{t('common.crash.title')}</h1>
        <p>{t('common.crash.body')}</p>
        <button type="button" onClick={() => window.location.reload()}>
          {t('common.crash.reload')}
        </button>{' '}
        <Link to="/" onClick={() => this.setState({ failed: false })}>
          {t('common.notFound.home')}
        </Link>
      </section>
    );
  }
}

export const ErrorBoundary = withTranslation()(Boundary);
