# Third-party notices — XW Code Web

The application includes the MIT-licensed protocol, crypto, WebRTC/Relay transport and client-core sources from liguobao/ds-harness-remote, with local adaptations. The original copyright notice and license accompany these sources. [Upstream project](https://github.com/liguobao/ds-harness-remote) · [MIT license text](THIRD-PARTY-LICENSES/ds-harness-remote-MIT.txt) · [Import and modification notes](src/vendor/README.md)

Major Web dependencies include React and React DOM, react-markdown, remark-gfm, zod, the @noble cryptography packages and @lukeburns/clatterjs, all licensed under MIT. Vite is an MIT-licensed build dependency. The production build emits `THIRD-PARTY-LICENSES.txt` for the application and vendored protocol libraries, plus `bundled-licenses.md` for bundled npm modules.

The self-hosted Relay and Host plugin runtime come from the same MIT upstream repository. The standalone browser application connects to them over the network; the combined Docker image includes the Relay. See the [upstream dependency record](../../docs/UPSTREAM.md) for the pinned inputs.
