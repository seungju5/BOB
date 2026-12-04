import UIKit
import Capacitor
import BackgroundTasks
#if canImport(PhoneStepsPlugin)
import PhoneStepsPlugin
#endif

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    private static let stepsRefreshTaskIdentifier = "com.bapmunna.app.steps-refresh"

    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Register BGAppRefreshTask before launch finishes per Apple BGTaskScheduler requirement.
        registerBackgroundStepRefresh()
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        // Sent when the application is about to move from active to inactive state. This can occur for certain types of temporary interruptions (such as an incoming phone call or SMS message) or when the user quits the application and it begins the transition to the background state.
        // Use this method to pause ongoing tasks, disable timers, and invalidate graphics rendering callbacks. Games should use this method to pause the game.
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        scheduleBackgroundStepRefreshIfConsented()
    }

    /**
     * [EN] Registers the periodic BGAppRefreshTask handler with BGTaskScheduler at launch.
     * [KR] 앱 시작 시 BGTaskScheduler에 주기적 백그라운드 걸음수 갱신 핸들러를 등록합니다.
     */
    private func registerBackgroundStepRefresh() {
        if #available(iOS 13.0, *) {
            BGTaskScheduler.shared.register(
                forTaskWithIdentifier: Self.stepsRefreshTaskIdentifier,
                using: nil
            ) { task in
                guard let refreshTask = task as? BGAppRefreshTask else {
                    task.setTaskCompleted(success: false)
                    return
                }
                #if canImport(PhoneStepsPlugin)
                BackgroundStepSync.shared.handleAppRefresh(refreshTask)
                #else
                refreshTask.expirationHandler = {
                    refreshTask.setTaskCompleted(success: false)
                }
                refreshTask.setTaskCompleted(success: false)
                #endif
            }
        }
    }

    /**
     * [EN] Schedules the next background step refresh only when step consent is active.
     * [KR] 사용자의 걸음수 연결 동의가 활성화된 경우에만 다음 백그라운드 갱신을 예약합니다.
     */
    private func scheduleBackgroundStepRefreshIfConsented() {
        if #available(iOS 13.0, *) {
            #if canImport(PhoneStepsPlugin)
            BackgroundStepSync.shared.scheduleNextRefreshIfConsented()
            #endif
        }
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state; here you can undo many of the changes made on entering the background.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        // Restart any tasks that were paused (or not yet started) while the application was inactive. If the application was previously in the background, optionally refresh the user interface.
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate. Save data if appropriate. See also applicationDidEnterBackground:.
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration",
                                          sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
