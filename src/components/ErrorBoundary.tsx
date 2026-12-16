import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * 顶层错误边界。
 *
 * 主窗口是「首帧后才显示」的，但组件渲染期抛错会让整棵树卸载，
 * 用户看到的是一个空白透明窗口，既没有错误信息也没有重试入口。
 * 这里兜住渲染期异常，至少给出可读提示与「重新加载」的操作。
 *
 * 只捕获渲染/生命周期错误；事件处理器与异步代码的异常不经过这里，
 * 那些路径各自已有 try/catch 或 toast 反馈。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 保留控制台日志：打包后用户可从开发者工具或日志中反馈具体堆栈
    console.error("界面渲染出错", error, info.componentStack);
  }

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="fatal-error">
        <h1>界面出错了</h1>
        <p>程序遇到了一个内部错误，配置数据未受影响。</p>
        <pre>{error.message}</pre>
        <div className="fatal-error-actions">
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
          <button type="button" onClick={() => this.setState({ error: null })}>
            返回
          </button>
        </div>
      </div>
    );
  }
}
