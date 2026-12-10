import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let setup = ServerViewController()
        let navigation = UINavigationController(rootViewController: setup)
        if let address = setup.savedAddress, let server = ServerAddress(address) {
            navigation.setViewControllers([setup, BrowserViewController(server: server)], animated: false)
        }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = navigation
        self.window = window
        window.makeKeyAndVisible()
    }
}
